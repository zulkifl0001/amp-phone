import { randomUUID } from 'crypto';
import { Anchor, JoinRoomPayload, Member, RoomState, Session, Version } from './types';

export const MAX_ROOM_SIZE = 5;
interface Room {
  id: string; hostId: string | null; members: Map<string, Member>;
  sockets: Map<string, string>; session: Session;
}

/** Owns the playback timeline; transport and Spotify credentials stay outside. */
export class Coordinator {
  readonly rooms = new Map<string, Room>();
  constructor(private now = Date.now) {}
  state(room: Room): RoomState {
    return { roomId: room.id, hostId: room.hostId,
      members: [...room.members.values()].map(m => ({ ...m })), session: { ...room.session } };
  }
  join(p: JoinRoomPayload, socketId: string): Room {
    if (!p || !/^[A-Z0-9]{4,6}$/.test(p.roomId) ||
        typeof p.memberId !== 'string' || !/^[a-zA-Z0-9_-]{12,100}$/.test(p.memberId) ||
        !['host', 'guest'].includes(p.role) || typeof p.name !== 'string') throw new Error('Invalid room details');
    let room = this.rooms.get(p.roomId);
    if (!room) {
      if (p.role !== 'host') throw new Error('Room not found. Ask the host for a new code.');
      room = { id: p.roomId, hostId: p.memberId, members: new Map(), sockets: new Map(),
        session: { epoch: randomUUID(), revision: 0, phase: 'idle', anchor: null, startAtServer: null } };
      this.rooms.set(p.roomId, room);
    }
    if (!room.members.has(p.memberId) && room.members.size >= MAX_ROOM_SIZE) throw new Error('Room is full');
    room.members.set(p.memberId, { id: p.memberId, name: p.name.slice(0, 40),
      role: room.hostId === p.memberId ? 'host' : 'guest', connected: true, ready: false, deviceName: null });
    room.sockets.set(p.memberId, socketId);
    if (['preparing', 'scheduled', 'playing'].includes(room.session.phase)) this.prepare(room);
    return room;
  }
  find(socketId: string): { room: Room; member: Member } | null {
    for (const room of this.rooms.values()) for (const [id, socket] of room.sockets) {
      if (socket === socketId) return { room, member: room.members.get(id)! };
    }
    return null;
  }
  matches(room: Room, version: Version): boolean {
    return !!version && version.epoch === room.session.epoch && version.revision === room.session.revision;
  }
  prepare(room: Room) {
    room.session = { ...room.session, revision: room.session.revision + 1, phase: 'preparing', startAtServer: null };
    for (const member of room.members.values()) member.ready = false;
  }
  validAnchor(a: Anchor): boolean {
    return !!a && !!a.track && typeof a.track.uri === 'string' &&
      /^spotify:track:[a-zA-Z0-9]+$/.test(a.track.uri) &&
      typeof a.track.name === 'string' && typeof a.track.artist === 'string' &&
      (a.track.albumArt === null || typeof a.track.albumArt === 'string') &&
      Number.isFinite(a.track.durationMs) && a.track.durationMs > 0 &&
      Number.isFinite(a.positionMs) && a.positionMs >= 0 && a.positionMs <= a.track.durationMs &&
      Number.isFinite(a.uncertaintyMs) && a.uncertaintyMs >= 0 && a.uncertaintyMs <= 2_000 &&
      typeof a.isPlaying === 'boolean' && Number.isFinite(a.atServerTime) &&
      Math.abs(this.now() - a.atServerTime) < 10_000;
  }
  observe(room: Room, anchor: Anchor, force = false) {
    if (!this.validAnchor(anchor)) return;
    const old = room.session.anchor;
    if (old && anchor.atServerTime <= old.atServerTime) return;
    const expected = old ? old.positionMs + (old.isPlaying ? anchor.atServerTime - old.atServerTime : 0) : 0;
    const changed = !old || old.track.uri !== anchor.track.uri || old.isPlaying !== anchor.isPlaying ||
      Math.abs(anchor.positionMs - expected) > Math.max(1_500, (old?.uncertaintyMs ?? 0) + anchor.uncertaintyMs);
    room.session.anchor = anchor;
    if (!anchor.isPlaying) {
      if (room.session.phase !== 'paused') this.pause(room);
    } else if (force || changed || room.session.phase === 'paused') this.prepare(room);
    this.maybeStart(room);
  }
  ready(room: Room, id: string, name: string) {
    const member = room.members.get(id);
    if (!member || !member.connected) return;
    member.ready = true; member.deviceName = name.slice(0, 80); this.maybeStart(room);
  }
  maybeStart(room: Room) {
    const anchor = room.session.anchor;
    if (room.session.phase !== 'preparing' || !anchor?.isPlaying ||
        this.now() - anchor.atServerTime > 5_000 || !room.members.get(room.hostId!)?.connected) return;
    const active = [...room.members.values()].filter(m => m.connected);
    if (active.length && active.every(m => m.ready))
      room.session = { ...room.session, phase: 'scheduled', startAtServer: this.now() + 1_000 };
  }
  pause(room: Room) {
    const at = this.now(); const anchor = room.session.anchor;
    room.session = { ...room.session, revision: room.session.revision + 1, phase: 'paused', startAtServer: null,
      anchor: anchor ? { ...anchor, positionMs: Math.min(anchor.track.durationMs,
        anchor.positionMs + (anchor.isPlaying ? at - anchor.atServerTime : 0)), atServerTime: at, isPlaying: false } : null };
    for (const member of room.members.values()) member.ready = false;
  }
  disconnect(socketId: string): Room | null {
    const found = this.find(socketId); if (!found) return null;
    found.member.connected = false; found.member.ready = false; found.room.sockets.delete(found.member.id);
    if (!['idle', 'paused'].includes(found.room.session.phase)) this.prepare(found.room);
    return found.room;
  }
  remove(roomId: string, memberId: string): Room | null {
    const room = this.rooms.get(roomId); if (!room) return null;
    room.members.delete(memberId); room.sockets.delete(memberId);
    if (!room.members.size) { this.rooms.delete(roomId); return null; }
    if (room.hostId === memberId) {
      room.hostId = [...room.members.values()].find(m => m.connected)?.id ?? room.members.keys().next().value!;
      for (const m of room.members.values()) m.role = m.id === room.hostId ? 'host' : 'guest';
      room.session.anchor = null; // New host supplies a fresh timeline.
    }
    if (!['idle', 'paused'].includes(room.session.phase)) this.prepare(room);
    return room;
  }
}

/** Configurable app-wide budget; this is not Spotify's published quota. */
export class ApiBudget {
  private requests: number[] = [];
  private blockedUntil = 0;
  constructor(private now = Date.now, private limit = 60) {}
  take(): { retryAfterMs: number } {
    const now = this.now(); this.requests = this.requests.filter(t => now - t < 30_000);
    const until = Math.max(this.blockedUntil, this.requests.length >= this.limit ? this.requests[0] + 30_000 : now);
    if (until > now) return { retryAfterMs: until - now };
    this.requests.push(now); return { retryAfterMs: 0 };
  }
  backoff(ms: number) { this.blockedUntil = Math.max(this.blockedUntil, this.now() + ms); }
}
