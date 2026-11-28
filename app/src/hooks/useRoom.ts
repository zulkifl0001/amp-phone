import { useEffect, useState } from 'react';
import { getSocket, memberId } from '../net/socket';
import type { Role, RoomState } from '../types';
export function useRoom(roomId: string, role: Role) {
  const [room, setRoom] = useState<RoomState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const socket = getSocket();
    const join = () => {
      setError(null); setConnected(true);
      socket.emit('join_room', { roomId, role, memberId, name: 'Phone ' + memberId.slice(-4).toUpperCase() });
    };
    const state = (s: RoomState) => { if (s.roomId === roomId) { setRoom(s); setError(null); } };
    const fail = (p: { message: string }) => setError(p.message);
    const disconnect = () => { setConnected(false); setRoom(null); };
    socket.on('connect', join); socket.on('disconnect', disconnect);
    socket.on('room_state', state); socket.on('join_error', fail);
    if (socket.connected) join(); else socket.connect();
    return () => {
      if (socket.connected) socket.emit('leave_room');
      socket.off('connect', join); socket.off('disconnect', disconnect);
      socket.off('room_state', state); socket.off('join_error', fail);
    };
  }, [roomId, role]);
  return { room, error, connected, memberId };
}
