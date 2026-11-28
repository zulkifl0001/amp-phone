import { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity,
  StyleSheet, Alert, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { getSocket } from '../src/net/socket';

function generateRoomId(): string {
  // Unambiguous characters only (no 0/O, 1/I/L)
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

export default function Landing() {
  const router = useRouter();
  const [connected, setConnected] = useState(false);
  const [showJoin, setShowJoin]   = useState(false);
  const [joinCode, setJoinCode]   = useState('');

  useEffect(() => {
    const socket = getSocket();
    const onConnect    = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    if (!socket.connected) socket.connect();
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);

  function createRoom() {
    router.push(`/host/${generateRoomId()}`);
  }

  function joinRoom() {
    const code = joinCode.trim().toUpperCase();
    if (code.length < 4) { Alert.alert('Enter a room code'); return; }
    router.push(`/guest/${code}`);
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* header */}
      <View style={styles.header}>
        <Text style={styles.title}>AmpPhone</Text>
        <Text style={styles.subtitle}>multi-device speaker sync</Text>
      </View>

      {/* connection status */}
      <View style={styles.statusRow}>
        <View style={[styles.dot, connected ? styles.dotOn : styles.dotOff]} />
        <Text style={styles.statusText}>{connected ? 'server connected' : 'connecting…'}</Text>
      </View>

      {/* actions */}
      {!showJoin ? (
        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.btn, styles.btnPrimary, !connected && styles.btnDisabled]}
            onPress={createRoom}
            disabled={!connected}
          >
            <Text style={styles.btnTextDark}>Create Room</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.btn, styles.btnOutline]}
            onPress={() => setShowJoin(true)}
          >
            <Text style={styles.btnTextLight}>Join with Code</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.actions}>
          <TextInput
            style={styles.codeInput}
            placeholder="ROOM CODE"
            placeholderTextColor="#444"
            value={joinCode}
            onChangeText={t => setJoinCode(t.toUpperCase())}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={6}
            autoFocus
          />
          <TouchableOpacity
            style={[styles.btn, styles.btnPrimary, !connected && styles.btnDisabled]}
            onPress={joinRoom}
            disabled={!connected}
          >
            <Text style={styles.btnTextDark}>Join</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => { setShowJoin(false); setJoinCode(''); }}>
            <Text style={styles.cancel}>Cancel</Text>
          </TouchableOpacity>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1, backgroundColor: '#0a0a0a',
    alignItems: 'center', justifyContent: 'center',
    padding: 32, gap: 28,
  },
  header:    { alignItems: 'center', gap: 6 },
  title:     { fontSize: 42, fontWeight: '800', color: '#fff', letterSpacing: -1.5 },
  subtitle:  { fontSize: 13, color: '#555' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot:       { width: 8, height: 8, borderRadius: 4 },
  dotOn:     { backgroundColor: '#22c55e' },
  dotOff:    { backgroundColor: '#444' },
  statusText:{ fontSize: 13, color: '#555' },
  actions:   { width: '100%', gap: 12 },
  btn:       { borderRadius: 14, paddingVertical: 17, alignItems: 'center' },
  btnPrimary:{ backgroundColor: '#fff' },
  btnOutline:{ borderWidth: 1, borderColor: '#2a2a2a' },
  btnDisabled:{ opacity: 0.35 },
  btnTextDark: { fontSize: 17, fontWeight: '700', color: '#000' },
  btnTextLight:{ fontSize: 17, fontWeight: '600', color: '#fff' },
  codeInput: {
    borderWidth: 1, borderColor: '#2a2a2a', borderRadius: 14,
    paddingVertical: 16, color: '#fff',
    fontSize: 28, fontWeight: '800',
    textAlign: 'center', letterSpacing: 8,
  },
  cancel: { textAlign: 'center', color: '#444', fontSize: 15, paddingVertical: 4 },
});
