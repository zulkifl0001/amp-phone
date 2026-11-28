'use strict';
const { io } = require('socket.io-client');

// ── args ───────────────────────────────────────────────────────────────────
const name       = process.argv[2] || 'device';
const skewArg    = process.argv.find(a => a.startsWith('--skew='));
const serverArg  = process.argv.find(a => a.startsWith('--server='));
const lagMinArg  = process.argv.find(a => a.startsWith('--lag-min='));
const lagMaxArg  = process.argv.find(a => a.startsWith('--lag-max='));

// SKEW = how many ms THIS device's clock is behind the server (positive = behind)
const SKEW       = skewArg   ? Number(skewArg.split('=')[1])          : 0;
const SERVER_URL = serverArg ? serverArg.split('=').slice(1).join('=') : 'http://localhost:3001';
// LAG = simulated one-way network delay range for this device
const LAG_MIN    = lagMinArg ? Number(lagMinArg.split('=')[1]) : 0;
const LAG_MAX    = lagMaxArg ? Number(lagMaxArg.split('=')[1]) : 0;

// Simulated local clock
const now   = () => Date.now() - SKEW;
const lag   = () => LAG_MIN + Math.random() * (LAG_MAX - LAG_MIN);

// ── socket ─────────────────────────────────────────────────────────────────
const socket = io(SERVER_URL, { reconnection: false });

// Wrap emit so every outgoing message is delayed by a random lag value,
// simulating this device's upload path to the server.
const _rawEmit = socket.emit.bind(socket);
socket.emit = (event, ...args) => {
  if (LAG_MAX > 0) {
    setTimeout(() => _rawEmit(event, ...args), lag());
  } else {
    _rawEmit(event, ...args);
  }
  return socket;
};

// Wrap on so every incoming message is delayed before being processed,
// simulating the download path from the server to this device.
const _rawOn = socket.on.bind(socket);
socket.on = (event, handler) => {
  if (LAG_MAX > 0 && !['connect', 'connect_error', 'disconnect'].includes(event)) {
    return _rawOn(event, (...args) => setTimeout(() => handler(...args), lag()));
  }
  return _rawOn(event, handler);
};

// ── state ──────────────────────────────────────────────────────────────────
const NUM_SAMPLES = 8;
const samples     = [];
let   bestSample  = null;

socket.on('connect', () => {
  console.log(`[${name}] connected to ${SERVER_URL}`);
  console.log(`[${name}] simulated clock skew: ${SKEW} ms behind server`);
  sendPing();
});

socket.on('connect_error', err => {
  console.error(`[${name}] connection failed: ${err.message}`);
  process.exit(1);
});

// ── NTP handshake ──────────────────────────────────────────────────────────
function sendPing() {
  socket.emit('sync_ping', { t0: now() });
}

socket.on('sync_pong', ({ t0, t1, t2 }) => {
  const t3     = now();
  const delay  = ((t3 - t0) - (t2 - t1)) / 2;
  const offset = ((t1 - t0) + (t2 - t3)) / 2;   // positive = server ahead of local
  samples.push({ delay, offset });

  if (samples.length < NUM_SAMPLES) {
    setTimeout(sendPing, 50);
    return;
  }

  // Pick the sample with the lowest round-trip delay (least network jitter)
  bestSample = samples.reduce((a, b) => (a.delay < b.delay ? a : b));

  console.log(`[${name}] clock sync done:`);
  console.log(`         measured offset : ${bestSample.offset.toFixed(1)} ms`);
  console.log(`         best RTT delay  : ${bestSample.delay.toFixed(1)} ms`);
  console.log(`         true skew was   : ${SKEW} ms  →  error: ${(bestSample.offset - SKEW).toFixed(1)} ms`);
  console.log(`[${name}] signalling ready…\n`);

  socket.emit('ready', { name });
});

// ── scheduled start ────────────────────────────────────────────────────────
socket.on('playback_cmd', ({ startAtServer }) => {
  const { offset } = bestSample;

  // serverTime = localTime + offset  →  localTime = serverTime - offset
  const localStart = startAtServer - offset;
  const wait       = localStart - now();

  console.log(`[${name}] playback_cmd received`);
  console.log(`         wait until fire : ${wait.toFixed(1)} ms`);

  if (wait < 0) {
    console.error(`[${name}] ✗ MISSED — already ${Math.abs(wait).toFixed(0)} ms past target`);
    socket.disconnect();
    return;
  }

  const scheduledAt = now();

  setTimeout(() => {
    const firedAt = now();
    const deltaMs = firedAt - localStart;
    const jitter  = (firedAt - scheduledAt) - wait;

    console.log(`[${name}] ▶ FIRED`);
    console.log(`         delta vs target   : ${deltaMs >= 0 ? '+' : ''}${deltaMs.toFixed(1)} ms`);
    console.log(`         setTimeout jitter : ${jitter  >= 0 ? '+' : ''}${jitter.toFixed(1)} ms`);

    socket.emit('result', { name, deltaMs });
    setTimeout(() => socket.disconnect(), 300);
  }, wait);
});
