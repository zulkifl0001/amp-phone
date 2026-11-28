import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { getSocket } from '../net/socket';

// Monotonic elapsed time avoids wall-clock adjustments moving scheduled starts.
const epoch = Date.now();
const origin = performance.now();
export const localNow = () => epoch + performance.now() - origin;
export interface ClockReading { offset: number; uncertaintyMs: number; measuredAt: number; }
export function useClockSync() {
  const [reading, setReading] = useState<ClockReading | null>(null);
  useEffect(() => {
    const socket = getSocket();
    let stopped = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    let pending: { id: string; t0: number } | null = null;
    let samples: { offset: number; rtt: number }[] = [];
    const cancel = () => { generation++; clearTimeout(timer); clearTimeout(timeout); pending = null; setReading(null); };
    const send = () => {
      if (stopped || !socket.connected) return;
      const t0 = localNow(); const id = generation + ':' + t0;
      pending = { id, t0 };
      socket.emit('sync_ping', { requestId: id, t0 });
      timeout = setTimeout(() => { pending = null; setReading(null); timer = setTimeout(start, 1_000); }, 2_000);
    };
    const start = () => { cancel(); samples = []; send(); };
    const pong = (p: { requestId: string; t0: number; t1: number; t2: number }) => {
      if (!pending || p.requestId !== pending.id || p.t0 !== pending.t0) return;
      const t3 = localNow(); clearTimeout(timeout); pending = null;
      const rtt = t3 - p.t0 - (p.t2 - p.t1);
      if (![p.t1, p.t2, rtt].every(Number.isFinite) || rtt < 0 || rtt > 1_000) {
        timer = setTimeout(start, 1_000); return;
      }
      samples.push({ offset: ((p.t1 - p.t0) + (p.t2 - t3)) / 2, rtt });
      if (samples.length < 8) { timer = setTimeout(send, 50); return; }
      const best = samples.reduce((a, b) => a.rtt < b.rtt ? a : b);
      setReading({ offset: best.offset, uncertaintyMs: best.rtt / 2, measuredAt: localNow() });
      // Keep the last reading while refreshing; invalidate only on failure/disconnect.
      timer = setTimeout(() => { generation++; samples = []; send(); }, 20_000);
    };
    socket.on('sync_pong', pong); socket.on('connect', start); socket.on('disconnect', cancel);
    const appState = AppState.addEventListener('change', state => { if (state === 'active') start(); else cancel(); });
    if (socket.connected) start();
    return () => { stopped = true; cancel(); appState.remove();
      socket.off('sync_pong', pong); socket.off('connect', start); socket.off('disconnect', cancel); };
  }, []);
  return { reading, offset: reading?.offset ?? null, synced: !!reading };
}
