export type Role = 'host' | 'guest';
export interface TrackInfo {
  uri: string; name: string; artist: string; albumArt: string | null;
  durationMs: number; positionMs: number;
}
export interface Anchor {
  track: TrackInfo; positionMs: number; atServerTime: number;
  uncertaintyMs: number; isPlaying: boolean;
}
export interface Session {
  epoch: string; revision: number;
  phase: 'idle' | 'preparing' | 'scheduled' | 'playing' | 'paused';
  anchor: Anchor | null; startAtServer: number | null;
}
export interface Member {
  id: string; name: string; role: Role; connected: boolean;
  ready: boolean; deviceName: string | null;
}
export interface RoomState {
  roomId: string; members: Member[]; hostId: string | null; session: Session;
}
export interface Version { epoch: string; revision: number; }
export interface JoinRoomPayload { roomId: string; memberId: string; role: Role; name: string; }
export interface ReadyPayload extends Version { deviceName: string; }
export interface HostObservation extends Version { anchor: Anchor; }
export interface ApiSlot { retryAfterMs: number; }
export interface ServerToClientEvents {
  room_state: (p: RoomState) => void;
  join_error: (p: { message: string }) => void;
  sync_pong: (p: { requestId: string; t0: number; t1: number; t2: number }) => void;
}
export interface ClientToServerEvents {
  join_room: (p: JoinRoomPayload) => void;
  leave_room: () => void;
  sync_ping: (p: { requestId: string; t0: number }) => void;
  host_sync: (p: HostObservation) => void;
  host_observation: (p: HostObservation) => void;
  host_pause: (p: Version) => void;
  device_ready: (p: ReadyPayload) => void;
  device_unready: (p: Version) => void;
  api_slot: (ack: (p: ApiSlot) => void) => void;
  api_backoff: (p: { retryAfterMs: number }) => void;
}
