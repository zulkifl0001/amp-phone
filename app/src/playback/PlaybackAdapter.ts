import type { TrackInfo } from '../../../server/src/types';
export interface Observation {
  track: TrackInfo | null;
  positionMs: number;
  isPlaying: boolean;
  deviceId: string;
  deviceName: string;
  sampledAt: number;
  uncertaintyMs: number;
  requestMs: number;
}
export interface PlaybackAdapter {
  prepare(): Promise<Observation>;
  observe(): Promise<Observation>;
  play(trackUri: string, positionMs: number | (() => number)): Promise<number>;
  seek(positionMs: number | (() => number)): Promise<number>;
  pause(isCurrent?: () => boolean): Promise<number>;
}
export class RetryableError extends Error {
  constructor(message: string, readonly retryAfterMs = 2_000) { super(message); }
}
