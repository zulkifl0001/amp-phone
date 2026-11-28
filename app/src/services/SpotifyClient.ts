import type { TrackInfo } from '../../../server/src/types';
import { Observation, PlaybackAdapter, RetryableError } from '../playback/PlaybackAdapter';
export type { TrackInfo };
const BASE = 'https://api.spotify.com/v1';
export class SpotifyClient implements PlaybackAdapter {
  private deviceId: string | null = null;
  private cooldown = 0;
  constructor(private getToken: () => Promise<string>,
    private now: () => number = Date.now,
    private slot: () => Promise<void> = async () => {},
    private backoff: (ms: number) => void = () => {}) {}
  private async call(path: string | (() => string), options?: RequestInit | (() => RequestInit)) {
    if (this.now() < this.cooldown) throw new RetryableError('Spotify is cooling down', this.cooldown - this.now());
    // Refresh auth and acquire request budget before measuring the HTTP leg.
    const token = await this.getToken();
    await this.slot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const begin = this.now();
    try {
      const res = await fetch(BASE + (typeof path === 'function' ? path() : path), { ...(typeof options === 'function' ? options() : options), signal: controller.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
      if (res.status === 429) {
        const seconds = Number(res.headers.get('Retry-After') ?? 5);
        const delay = Math.max(1_000, Number.isFinite(seconds) ? seconds * 1_000 : 5_000);
        this.cooldown = this.now() + delay; this.backoff(delay);
        throw new RetryableError('Spotify asked us to wait', delay);
      }
      if (!res.ok) throw new RetryableError('Spotify ' + res.status + '. Open Spotify on the selected phone.', res.status >= 500 ? 3_000 : 5_000);
      const data = res.status === 204 ? null : await res.json();
      return { data, begin, end: this.now() };
    } finally { clearTimeout(timer); }
  }
  private snapshot(result: Awaited<ReturnType<SpotifyClient['call']>>): Observation {
    const { data, begin, end } = result;
    if (!data?.device?.id || data.device.is_restricted || data.device.is_active === false) throw new RetryableError('Open Spotify and play a song on this phone.');
    if (this.deviceId && data.device.id !== this.deviceId) throw new RetryableError('Spotify moved to another device. Switch it back to the selected phone.');
    const item = data.item;
    const track: TrackInfo | null = item?.type === 'track' && Number.isFinite(item.duration_ms) ? {
      uri: item.uri, name: item.name, artist: item.artists?.[0]?.name ?? '',
      albumArt: item.album?.images?.[0]?.url ?? null, durationMs: item.duration_ms,
      positionMs: data.progress_ms ?? 0,
    } : null;
    if (!Number.isFinite(data.progress_ms)) throw new RetryableError('Waiting for a valid Spotify position.');
    return { track, positionMs: data.progress_ms, isPlaying: data.is_playing === true,
      deviceId: data.device.id, deviceName: data.device.name ?? 'Spotify device',
      sampledAt: (begin + end) / 2,
      // HTTP midpoint is an estimate, not an acoustic timestamp. Include a noise floor.
      uncertaintyMs: (end - begin) / 2 + 100, requestMs: end - begin };
  }
  async prepare() {
    const observation = this.snapshot(await this.call('/me/player'));
    this.deviceId = observation.deviceId;
    return observation;
  }
  async observe() { return this.snapshot(await this.call('/me/player')); }
  private target(path: string) {
    if (!this.deviceId) throw new RetryableError('Prepare the Spotify device first');
    return path + (path.includes('?') ? '&' : '?') + 'device_id=' + encodeURIComponent(this.deviceId);
  }
  async play(uri: string, position: number | (() => number)) {
    const r = await this.call(this.target('/me/player/play'), () => ({
      method: 'PUT', body: JSON.stringify({ uris: [uri], position_ms: Math.max(0, Math.round(typeof position === 'function' ? position() : position)) }),
    })); return r.end - r.begin;
  }
  async seek(position: number | (() => number)) {
    const r = await this.call(() => this.target('/me/player/seek?position_ms=' + Math.max(0, Math.round(typeof position === 'function' ? position() : position))), { method: 'PUT' });
    return r.end - r.begin;
  }
  async pause(isCurrent: () => boolean = () => true) {
    const r = await this.call(() => {
      if (!isCurrent()) throw new RetryableError('Playback changed');
      return this.target('/me/player/pause');
    }, { method: 'PUT' });
    return r.end - r.begin;
  }
}
