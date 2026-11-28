const { test } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
require('ts-node').register({ skipProject: true, transpileOnly: true,
  compilerOptions: { module: 'commonjs', moduleResolution: 'node', target: 'ES2020', esModuleInterop: true } });
const { createServer } = require('../server/src/index.ts');
const wait = (socket, predicate) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { socket.off('room_state', onState); reject(new Error('Room state timeout')); }, 5000);
  function onState(state) { if (predicate(state)) { clearTimeout(timer); socket.off('room_state', onState); resolve(state); } }
  socket.on('room_state', onState);
});
test('real sockets: prepare barrier, unauthorized pause, reconnect, host handoff', { timeout: 15000 }, async () => {
  const server = createServer();
  await new Promise(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
  const port = server.httpServer.address().port;
  const h = io('http://127.0.0.1:' + port, { autoConnect: false, reconnection: false, transports: ['websocket'] });
  const g = io('http://127.0.0.1:' + port, { autoConnect: false, reconnection: false, transports: ['websocket'] });
  const hid = 'host_transport_test'; const gid = 'guest_transport_test';
  const joinHost = () => h.emit('join_room', { roomId: 'ABC123', memberId: hid, name: 'H', role: 'host' });
  const joinGuest = () => g.emit('join_room', { roomId: 'ABC123', memberId: gid, name: 'G', role: 'guest' });
  h.on('connect', joinHost); g.on('connect', joinGuest);
  try {
    let pending = wait(h, s => s.members.length === 1);
    h.connect(); let state = await pending;
    pending = wait(h, s => s.members.length === 2); g.connect(); state = await pending;
    const track = { uri: 'spotify:track:abc123', name: 'T', artist: 'A', albumArt: null, durationMs: 100000, positionMs: 1000 };
    pending = wait(h, s => s.session.phase === 'preparing');
    h.emit('host_sync', { epoch: state.session.epoch, revision: state.session.revision,
      anchor: { track, positionMs: 1000, isPlaying: true, atServerTime: Date.now(), uncertaintyMs: 100 } });
    state = await pending;
    const version = { epoch: state.session.epoch, revision: state.session.revision };
    pending = wait(h, s => s.members.find(m => m.id === hid).ready);
    h.emit('device_ready', { ...version, deviceName: 'Host phone' }); state = await pending;
    assert.equal(state.session.phase, 'preparing');
    pending = wait(h, s => s.session.phase === 'scheduled');
    g.emit('device_ready', { ...version, deviceName: 'Guest phone' }); state = await pending;
    g.emit('host_pause', version);
    pending = wait(h, s => s.session.phase === 'playing'); state = await pending;
    assert.equal(state.session.revision, version.revision);
    pending = wait(h, s => !s.members.find(m => m.id === gid).connected);
    g.disconnect(); state = await pending;
    pending = wait(h, s => s.members.find(m => m.id === gid).connected);
    g.connect(); state = await pending;
    assert.equal(state.members.length, 2); assert.equal(state.hostId, hid);
    pending = wait(g, s => s.hostId === gid);
    h.emit('leave_room'); state = await pending;
    assert.equal(state.members[0].role, 'host');
    assert.equal(state.session.anchor, null);
  } finally { h.disconnect(); g.disconnect(); await server.close(); }
});
