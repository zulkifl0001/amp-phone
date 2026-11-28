import { Socket } from 'socket.io';
import { ClientToServerEvents, ServerToClientEvents } from './types';
export function registerSyncHandlers(socket: Socket<ClientToServerEvents, ServerToClientEvents>) {
  socket.on('sync_ping', p => {
    if (!p || typeof p.requestId !== 'string' || !Number.isFinite(p.t0)) return;
    const t1 = Date.now();
    socket.emit('sync_pong', { requestId: p.requestId, t0: p.t0, t1, t2: Date.now() });
  });
}
