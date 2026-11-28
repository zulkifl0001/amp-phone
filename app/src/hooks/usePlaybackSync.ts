import { useEffect, useRef, useState } from 'react';
import { getSocket, memberId } from '../net/socket';
import { localNow, ClockReading } from './useClockSync';
import { SpotifyClient } from '../services/SpotifyClient';
import { PlaybackController, PlaybackView } from '../playback/PlaybackController';
import type { RoomState } from '../types';
export function usePlaybackSync({ client, room, clock, connected }: {
  client: SpotifyClient | null; room: RoomState | null; clock: ClockReading | null; connected: boolean;
}) {
  const [view, setView] = useState<PlaybackView>({ status: 'idle', track: null, deviceName: null, delayMs: null, uncertaintyMs: null, message: null });
  const controller = useRef<PlaybackController | null>(null);
  const inputs = useRef({ room, clock, connected }); inputs.current = { room, clock, connected };
  useEffect(() => {
    if (!client) return;
    const c = new PlaybackController({ memberId, adapter: client, now: localNow, onChange: setView,
      onDiagnostic: event => { if (__DEV__) console.info('[sync]', JSON.stringify(event)); },
      emit: (event, payload) => getSocket().emit(event, payload) });
    controller.current = c;
    c.update(inputs.current.room, inputs.current.clock, inputs.current.connected);
    return () => { c.stop(); controller.current = null; };
  }, [client]);
  useEffect(() => { controller.current?.update(room, clock, connected); }, [room, clock, connected]);
  return { ...view, syncNow: () => controller.current?.requestSync(), pause: () => controller.current?.requestPause() };
}
