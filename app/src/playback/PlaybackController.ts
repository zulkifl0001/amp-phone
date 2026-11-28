import type { Anchor, RoomState, Version, TrackInfo } from '../../../server/src/types';
import type { Observation, PlaybackAdapter } from './PlaybackAdapter';
import { RetryableError } from './PlaybackAdapter';

export type PlaybackStatus = 'idle' | 'preparing' | 'starting' | 'aligning' | 'playing' | 'paused' | 'recovering';
export interface PlaybackView {
  status: PlaybackStatus; track: TrackInfo | null; deviceName: string | null;
  delayMs: number | null; uncertaintyMs: number | null; message: string | null;
}
export interface Clock {
  offset: number; uncertaintyMs: number; measuredAt: number;
}
interface Options {
  memberId: string;
  adapter: PlaybackAdapter;
  now: () => number;
  emit: (event: 'host_sync' | 'host_observation' | 'device_ready' | 'device_unready' | 'host_pause', payload: any) => void;
  onChange: (view: PlaybackView) => void;
  onDiagnostic?: (event: Record<string, string | number | null>) => void;
  autoRun?: boolean;
}
/** One serialized loop owns all reads/commands. HTTP acknowledgement is never proof of acoustic sync. */
export class PlaybackController {
  private room: RoomState | null = null;
  private clock: Clock | null = null;
  private connected = false;
  private generation = 0;
  private busy = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private prepared = false;
  private readySent = false;
  private pausedVersion = '';
  private syncWanted = false;
  private awaitingPause = false;
  private latest: Observation | null = null;
  private stable = 0;
  private mismatches = 0;
  private settleUntil = 0;
  private alignUntil = 0;
  private latency = 250;
  private pendingCommand: { expected: number; at: number; kind: string } | null = null;
  private view: PlaybackView = { status: 'idle', track: null, deviceName: null, delayMs: null, uncertaintyMs: null, message: null };
  constructor(private options: Options) {}
  private version(): Version { return { epoch: this.room!.session.epoch, revision: this.room!.session.revision }; }
  private key() { const v = this.version(); return v.epoch + ':' + v.revision; }
  private host() { return this.room?.hostId === this.options.memberId; }
  private publish(patch: Partial<PlaybackView>) {
    this.view = { ...this.view, ...patch }; this.options.onChange({ ...this.view });
  }
  private trace(event: string, fields: Record<string, string | number | null> = {}) {
    this.options.onDiagnostic?.({ event, localMs: this.options.now(), revision: this.room?.session.revision ?? null, ...fields });
  }
  update(room: RoomState | null, clock: Clock | null, connected: boolean) {
    const previous = this.room;
    const changed = room?.session.epoch !== previous?.session.epoch || room?.session.revision !== previous?.session.revision;
    const connectivityChanged = connected !== this.connected || !!clock !== !!this.clock;
    this.room = room; this.clock = clock; this.connected = connected;
    if (changed || connectivityChanged) {
      this.generation++; this.prepared = false; this.readySent = false;
      this.stable = 0; this.mismatches = 0; this.pendingCommand = null;
      this.latest = null;
      if (room?.session.phase === 'paused' || !room) this.awaitingPause = false;
      this.alignUntil = this.options.now() + 12_000;
      this.publish({ delayMs: null, uncertaintyMs: null, message: null, track: room?.session.anchor?.track ?? null });
    }
    if (changed || connectivityChanged || previous?.session.phase !== room?.session.phase) this.wake();
  }
  requestSync() { if (this.host()) { this.syncWanted = true; this.wake(); } }
  requestPause() {
    if (!this.host() || !this.room || !this.connected) return;
    this.syncWanted = false;
    this.awaitingPause = true;
    // Locally invalidate any in-flight read immediately, before the server echo.
    this.generation++;
    this.options.emit('host_pause', this.version());
    this.publish({ status: 'recovering', message: 'Pausing room…' });
    this.wake();
  }
  private wake(delay = 0) {
    if (this.options.autoRun === false || this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.tick(); }, delay);
  }
  stop() { this.stopped = true; this.generation++; if (this.timer) clearTimeout(this.timer); }
  private valid(g: number) { return !this.stopped && this.connected && g === this.generation; }
  private anchor(observation: Observation): Anchor | null {
    if (!observation.track || !this.clock) return null;
    return { track: observation.track, positionMs: observation.positionMs,
      atServerTime: observation.sampledAt + this.clock.offset,
      uncertaintyMs: observation.uncertaintyMs + this.clock.uncertaintyMs, isPlaying: observation.isPlaying };
  }
  private target(at: number): number | null {
    const anchor = this.room?.session.anchor;
    if (!anchor || !this.clock || !anchor.isPlaying) return null;
    if (this.options.now() + this.clock.offset - anchor.atServerTime > 8_000) return null;
    const pos = anchor.positionMs + at + this.clock.offset - anchor.atServerTime;
    // Never send a seek past the track boundary (Spotify may advance the queue).
    return pos >= 0 && pos < anchor.track.durationMs - 250 ? pos : null;
  }
  private commandPosition = () => {
    const position = this.target(this.options.now() + this.latency);
    if (position === null) throw new RetryableError('Waiting for a fresh host position');
    return position;
  };
  private async command(kind: 'play' | 'seek', g: number) {
    const uri = this.room!.session.anchor!.track.uri;
    // Re-evaluated after auth/budget acquisition, immediately before fetch.
    let requested = 0; let sent = 0;
    const position = () => {
      if (!this.valid(g)) throw new RetryableError('Playback changed');
      sent = this.options.now(); requested = this.commandPosition(); return requested;
    };
    const duration = kind === 'play'
      ? await this.options.adapter.play(uri, position)
      : await this.options.adapter.seek(position);
    if (!this.valid(g)) return;
    this.trace('command', { kind, requestMs: duration, estimatedLatencyMs: this.latency, positionMs: requested });
    this.latest = null;
    this.pendingCommand = { expected: requested, at: sent, kind };
    // HTTP duration seeds the estimate only; later playback observations refine it.
    this.latency = Math.min(1_500, Math.max(50, this.latency * 0.8 + duration * 0.1));
    this.settleUntil = this.options.now() + 1_200;
    this.stable = 0; this.mismatches = 0;
    this.publish({ status: 'aligning', message: 'Checking playback alignment…' });
  }
  /** Public single step permits deterministic delay/race tests without React or Spotify. */
  async tick(): Promise<number> {
    if (this.busy || this.stopped) return 0;
    this.busy = true;
    const g = this.generation;
    let next = 2_000;
    try {
      if (!this.room || !this.connected) { this.publish({ status: 'recovering', message: 'Reconnecting to room…' }); return next; }
      const session = this.room.session;
      if (this.awaitingPause && session.phase !== 'paused') {
        if (this.host()) this.options.emit('host_pause', this.version());
        return next;
      }
      if (session.phase === 'paused' && !this.syncWanted) {
        if (this.pausedVersion !== this.key()) {
          // Preparation may be needed on a newly joined phone. It selects a device but does not play audio.
          if (!this.prepared) {
            const observed = await this.options.adapter.prepare();
            if (!this.valid(g)) return next;
            this.prepared = true; this.publish({ deviceName: observed.deviceName });
          }
          await this.options.adapter.pause(() => this.valid(g));
          if (!this.valid(g)) return next;
          this.pausedVersion = this.key();
        }
        this.publish({ status: 'paused', delayMs: null, message: null }); return next;
      }
      if (session.phase === 'idle' && !this.syncWanted) { this.publish({ status: 'idle', message: null }); return next; }
      if (!this.clock || this.options.now() - this.clock.measuredAt > 30_000 || this.clock.uncertaintyMs > 150) {
        if (this.readySent || this.room.members.find(m => m.id === this.options.memberId)?.ready)
          this.options.emit('device_unready', this.version());
        this.readySent = false;
        this.publish({ status: 'preparing', message: 'Waiting for a reliable clock connection…' }); return next;
      }
      let observation: Observation;
      // A prepared guest with a different track can dispatch directly at its
      // deadline; an extra cloud read here would reintroduce startup delay.
      if (this.prepared && !this.host() && ['scheduled', 'playing'].includes(session.phase) &&
          this.latest && (!this.latest.isPlaying || this.latest.track?.uri !== session.anchor?.track.uri)) {
        const wait = (session.startAtServer ?? 0) - this.latency - this.options.now() - this.clock.offset;
        if (wait > 0) { next = wait; this.publish({ status: 'starting' }); return next; }
        await this.command('play', g); next = this.options.now() < this.alignUntil ? 1_200 : 4_000; return next;
      }
      if (!this.prepared) {
        this.publish({ status: 'preparing', message: 'Checking Spotify device…' });
        observation = await this.options.adapter.prepare();
        if (!this.valid(g)) return next;
        this.prepared = true;
        if (!this.view.deviceName) this.latency = Math.min(1_500, Math.max(50, observation.requestMs / 2));
        this.publish({ deviceName: observation.deviceName });
      } else {
        if (this.options.now() < this.settleUntil) { next = this.settleUntil - this.options.now(); return next; }
        observation = await this.options.adapter.observe();
        if (!this.valid(g)) return next;
      }
      this.latest = observation;
      if (this.syncWanted && this.host()) {
        if (!observation.isPlaying || !observation.track) throw new RetryableError('Play a song in Spotify on this phone, then sync.');
        this.syncWanted = false;
        this.options.emit('host_sync', { ...this.version(), anchor: this.anchor(observation)! });
        this.publish({ status: 'preparing', track: observation.track, message: 'Waiting for the other phones…' });
        return next;
      }
      if (this.host()) {
        const anchor = this.anchor(observation);
        if (anchor) this.options.emit('host_observation', { ...this.version(), anchor });
      }
      if (!this.readySent && session.phase === 'preparing') {
        this.readySent = true;
        this.options.emit('device_ready', { ...this.version(), deviceName: observation.deviceName });
      }
      if (session.phase === 'preparing') {
        this.publish({ status: 'preparing', message: 'Waiting for all connected phones…' }); return next;
      }
      if (this.host()) {
        this.publish({ status: 'playing', track: observation.track, message: 'Host playback is the reference.', delayMs: 0 });
        next = 2_000; return next;
      }
      if (session.startAtServer && this.options.now() + this.clock.offset < session.startAtServer - this.latency) {
        next = Math.max(50, session.startAtServer - this.latency - this.options.now() - this.clock.offset);
        this.publish({ status: 'starting', message: 'Starting together…' }); return next;
      }
      const expected = this.target(observation.sampledAt);
      if (expected === null) {
        this.stable = 0;
        this.publish({ status: 'recovering', message: 'Waiting for a fresh host position…' }); return next;
      }
      if (!observation.isPlaying || observation.track?.uri !== session.anchor?.track.uri) {
        await this.command('play', g); next = this.options.now() < this.alignUntil ? 1_200 : 4_000; return next;
      }
      const drift = observation.positionMs - expected;
      const uncertainty = observation.uncertaintyMs + this.clock.uncertaintyMs + session.anchor!.uncertaintyMs;
      this.trace('observation', { driftMs: drift, uncertaintyMs: uncertainty, requestMs: observation.requestMs });
      this.publish({ track: observation.track, delayMs: drift, uncertaintyMs: uncertainty });
      // Infer command-to-playhead latency from a subsequent advancing observation.
      // This is approximate: cloud state and output latency are not directly observable.
      if (this.pendingCommand && observation.uncertaintyMs < 400) {
        const p = this.pendingCommand;
        const inferred = observation.sampledAt - p.at - (observation.positionMs - p.expected);
        if (inferred >= 0 && inferred <= 2_000) this.latency = this.latency * 0.5 + inferred * 0.5;
        this.pendingCommand = null;
      }
      const threshold = Math.max(180, uncertainty);
      if (Math.abs(drift) > threshold) {
        this.stable = 0; this.mismatches++;
        this.publish({ status: 'aligning', message: 'Aligning with the host…' });
        if (this.mismatches >= 2 || Math.abs(drift) > Math.max(800, uncertainty * 2)) {
          await this.command('seek', g); next = this.options.now() < this.alignUntil ? 1_200 : 4_000; return next;
        }
      } else {
        this.mismatches = 0;
        this.stable = uncertainty <= 400 ? this.stable + 1 : 0;
        this.publish({ status: this.stable >= 3 ? 'playing' : 'aligning',
          message: this.stable >= 3 ? 'Alignment estimated from Spotify; speaker timing may differ.' : 'Checking playback alignment…' });
      }
      next = this.stable >= 3 || this.options.now() > this.alignUntil ? 4_000 : 1_200;
      return next;
    } catch (error) {
      if (this.valid(g)) {
        next = error instanceof RetryableError ? Math.max(1_000, error.retryAfterMs) : 3_000;
        this.stable = 0;
        this.publish({ status: 'recovering', message: error instanceof Error ? error.message : 'Playback temporarily unavailable' });
      }
      return next;
    } finally {
      this.busy = false;
      if (!this.stopped) this.wake(g === this.generation ? next : 0);
    }
  }
}
