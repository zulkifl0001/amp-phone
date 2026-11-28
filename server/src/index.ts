import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { ClientToServerEvents, ServerToClientEvents } from './types';
import { ApiBudget, Coordinator } from './rooms';
import { registerSyncHandlers } from './sync';

export function createServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, { cors: { origin: '*' }, maxHttpBufferSize: 16_384 });
  const coordinator = new Coordinator();
  const limit = Number(process.env.SPOTIFY_REQUESTS_PER_30S ?? 60);
  const budget = new ApiBudget(Date.now, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 60);
  const expiry = new Map<string, ReturnType<typeof setTimeout>>();
  let closing = false;
  const broadcast = (room: Parameters<Coordinator['state']>[0]) => io.to(room.id).emit('room_state', coordinator.state(room));
  app.get('/health', (_req, res) => res.json({ ok: true, protocol: 2 }));
  io.on('connection', socket => {
    registerSyncHandlers(socket);
    const leave = (permanent: boolean) => {
      const found = coordinator.find(socket.id); if (!found) return;
      const { room, member } = found; socket.leave(room.id);
      coordinator.disconnect(socket.id);
      if (permanent) {
        const remaining = coordinator.remove(room.id, member.id); if (remaining) broadcast(remaining);
      } else {
        broadcast(room);
        const key = room.id + ':' + member.id;
        expiry.set(key, setTimeout(() => {
          expiry.delete(key);
          if (room.members.get(member.id)?.connected) return;
          const remaining = coordinator.remove(room.id, member.id); if (remaining) broadcast(remaining);
        }, 20_000));
      }
    };
    socket.on('join_room', p => {
      try {
        const previous = coordinator.find(socket.id);
        if (previous && (previous.room.id !== p?.roomId || previous.member.id !== p?.memberId)) leave(true);
        const room = coordinator.join(p, socket.id);
        const key = room.id + ':' + p.memberId;
        clearTimeout(expiry.get(key)); expiry.delete(key);
        socket.join(room.id); broadcast(room);
      } catch (error) { socket.emit('join_error', { message: (error as Error).message }); }
    });
    socket.on('leave_room', () => leave(true));
    socket.on('disconnect', () => leave(closing));
    socket.on('host_sync', p => {
      const f = coordinator.find(socket.id);
      if (!f || f.member.id !== f.room.hostId || !coordinator.matches(f.room, p)) return;
      coordinator.observe(f.room, p.anchor, true); broadcast(f.room);
    });
    socket.on('host_observation', p => {
      const f = coordinator.find(socket.id);
      if (!f || f.member.id !== f.room.hostId || !coordinator.matches(f.room, p) || f.room.session.phase === 'idle') return;
      coordinator.observe(f.room, p.anchor); broadcast(f.room);
    });
    socket.on('host_pause', p => {
      const f = coordinator.find(socket.id);
      if (!f || f.member.id !== f.room.hostId || !coordinator.matches(f.room, p)) return;
      coordinator.pause(f.room); broadcast(f.room);
    });
    socket.on('device_ready', p => {
      const f = coordinator.find(socket.id);
      if (!f || !coordinator.matches(f.room, p) || typeof p.deviceName !== 'string') return;
      coordinator.ready(f.room, f.member.id, p.deviceName); broadcast(f.room);
    });
    socket.on('device_unready', p => {
      const f = coordinator.find(socket.id);
      if (!f || !coordinator.matches(f.room, p)) return;
      if (f.member.ready && !['paused', 'idle'].includes(f.room.session.phase)) coordinator.prepare(f.room);
      f.member.ready = false; broadcast(f.room);
    });
    socket.on('api_slot', ack => { if (typeof ack === 'function') ack(coordinator.find(socket.id) ? budget.take() : { retryAfterMs: 2_000 }); });
    socket.on('api_backoff', p => {
      if (coordinator.find(socket.id) && p && Number.isFinite(p.retryAfterMs) && p.retryAfterMs > 0) budget.backoff(Math.min(p.retryAfterMs, 300_000));
    });
  });
  const timer = setInterval(() => {
    for (const room of coordinator.rooms.values()) {
      if (room.session.phase === 'scheduled' && Date.now() >= room.session.startAtServer!) {
        room.session.phase = 'playing'; broadcast(room);
      }
    }
  }, 200);
  return { httpServer, io, coordinator, close: async () => {
    closing = true;
    clearInterval(timer); for (const t of expiry.values()) clearTimeout(t);
    await new Promise<void>(resolve => io.close(() => resolve()));
  } };
}
if (require.main === module) {
  createServer().httpServer.listen(process.env.PORT || 3001, () => console.log('[server] AmpPhone protocol 2 listening'));
}
