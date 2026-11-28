import { useLocalSearchParams, useRouter } from 'expo-router';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Share, Linking, Image } from 'react-native';
import { useRoom } from './hooks/useRoom';
import { useClockSync } from './hooks/useClockSync';
import { useSpotifyAuth } from './hooks/useSpotifyAuth';
import { usePlaybackSync } from './hooks/usePlaybackSync';
import type { Role } from './types';
import * as ExpoLinking from 'expo-linking';
import QRCode from 'react-native-qrcode-svg';
const labels = {
  idle: 'Ready to connect playback', preparing: 'Preparing phones', starting: 'Starting playback',
  aligning: 'Playing · aligning', playing: 'Playing · alignment estimated', paused: 'Paused', recovering: 'Recovering connection',
};
export default function RoomScreen({ initialRole }: { initialRole: Role }) {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  const router = useRouter();
  const { room, error, connected, memberId } = useRoom(roomId, initialRole);
  const { reading } = useClockSync();
  const { isAuthenticated, client, login, redirectUri } = useSpotifyAuth();
  const playback = usePlaybackSync({ client, room, clock: reading, connected });
  const isHost = room?.hostId === memberId;
  const roomLink = ExpoLinking.createURL('/guest/' + roomId);
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <TouchableOpacity onPress={() => router.back()}><Text style={styles.link}>‹ Leave room</Text></TouchableOpacity>
      <Text style={styles.heading}>AmpPhone</Text>
      <Text style={styles.code}>{roomId}</Text>
      <Text style={styles.muted}>{connected ? 'Connected' : 'Reconnecting…'} · {isHost ? 'You are the host' : 'Guest phone'}</Text>
      {error && <Text style={styles.error}>{error}</Text>}
      <TouchableOpacity style={styles.secondary} onPress={() => void Share.share({
        message: 'Join AmpPhone room ' + roomId + '\n' + roomLink,
      })}><Text style={styles.text}>Share room</Text></TouchableOpacity>
      {isHost && <View style={{ alignItems: 'center', padding: 12 }}>
        <QRCode value={roomLink} size={140} />
      </View>}
      <View style={styles.card}>
        {!isAuthenticated ? (
          <TouchableOpacity style={styles.primary} onPress={login}><Text style={styles.dark}>Connect Spotify</Text></TouchableOpacity>
        ) : (
          <>
            <Text style={styles.title}>{labels[playback.status]}</Text>
            {playback.track?.albumArt && <Image style={styles.art} source={{ uri: playback.track.albumArt }} />}
            <Text style={styles.text}>{playback.track?.name ?? 'Choose a song in Spotify'}</Text>
            <Text style={styles.muted}>{playback.track?.artist}</Text>
            <Text style={styles.muted}>{playback.deviceName ? 'Selected device: ' + playback.deviceName : 'Play Spotify on this phone to select its device.'}</Text>
            {playback.message && <Text style={styles.muted}>{playback.message}</Text>}
            {playback.delayMs !== null && !isHost && <Text style={styles.muted}>
              Estimated offset: {Math.round(playback.delayMs)} ms{playback.uncertaintyMs !== null ? ' · uncertainty ±' + Math.round(playback.uncertaintyMs) + ' ms' : ''}
            </Text>}
            <TouchableOpacity style={styles.secondary} onPress={() => void Linking.openURL('spotify://')}><Text style={styles.text}>Open Spotify</Text></TouchableOpacity>
            {isHost && <>
              <Text style={styles.muted}>Play a song on this phone, then sync the room. The host keeps playing while guests align.</Text>
              <TouchableOpacity style={[styles.primary, (!reading || !connected) && styles.disabled]}
                disabled={!reading || !connected} onPress={playback.syncNow}><Text style={styles.dark}>Sync this song / Retry</Text></TouchableOpacity>
              <TouchableOpacity style={styles.secondary} disabled={!connected} onPress={playback.pause}><Text style={styles.text}>Pause room</Text></TouchableOpacity>
            </>}
          </>
        )}
        {__DEV__ && !isAuthenticated && <Text selectable style={styles.muted}>Spotify redirect: {redirectUri}</Text>}
      </View>
      <Text style={styles.title}>Phones · {room?.members.length ?? 0}/5</Text>
      {room?.members.map(m => <View key={m.id} style={styles.card}>
        <Text style={styles.text}>{m.name}{m.id === memberId ? ' (you)' : ''}{m.role === 'host' ? ' · host' : ''}</Text>
        <Text style={styles.muted}>{!m.connected ? 'Reconnecting…' : m.ready ? 'Ready' : 'Waiting'}{m.deviceName ? ' · ' + m.deviceName : ''}</Text>
      </View>)}
      <Text style={styles.muted}>Keep AmpPhone open on each phone during synchronization. Spotify controls the audio; the displayed offset is an estimate.</Text>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0a0a0a' },
  content: { padding: 24, paddingTop: 54, gap: 16, paddingBottom: 48 },
  heading: { color: '#fff', fontSize: 34, fontWeight: '800' },
  title: { color: '#fff', fontSize: 18, fontWeight: '700' },
  code: { color: '#1DB954', fontSize: 30, fontWeight: '800', letterSpacing: 6 },
  card: { backgroundColor: '#171717', padding: 18, borderRadius: 16, gap: 12 },
  text: { color: '#fff', fontSize: 16 },
  muted: { color: '#aaa', fontSize: 13, lineHeight: 20 },
  link: { color: '#ddd', fontSize: 16 }, error: { color: '#ff7777' },
  primary: { padding: 16, borderRadius: 12, backgroundColor: '#1DB954', alignItems: 'center' },
  secondary: { padding: 14, borderRadius: 12, borderColor: '#444', borderWidth: 1, alignItems: 'center' },
  dark: { color: '#000', fontWeight: '700', fontSize: 16 },
  disabled: { opacity: 0.4 }, art: { width: 100, height: 100, borderRadius: 10 },
});
