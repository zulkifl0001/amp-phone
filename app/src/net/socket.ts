import { io, Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../../../server/src/types';
export const SERVER_URL = process.env.EXPO_PUBLIC_SERVER_URL ?? 'http://localhost:3001';
let socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;
// Session-local reconnect identity, never sent to Spotify.
export const memberId = 'phone_' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
export function getSocket() {
  if (!socket) socket = io(SERVER_URL, { autoConnect: false, transports: ['polling', 'websocket'] });
  return socket;
}
