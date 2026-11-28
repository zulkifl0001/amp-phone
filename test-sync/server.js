'use strict';
const http       = require('http');
const { Server } = require('socket.io');

// How many devices must signal "ready" before we broadcast the play command.
const clientsArg   = process.argv.find(a => a.startsWith('--clients='));
const TARGET_COUNT = clientsArg ? Number(clientsArg.split('=')[1]) : 2;

const httpServer = http.createServer();
const io         = new Server(httpServer, { cors: { origin: '*' } });

const readyClients = new Map();   // socketId → name
const results      = new Map();   // name → deltaMs
let playFired = false;

io.on('connection', socket => {
  console.log(`[S] + ${socket.id.slice(0, 6)} connected`);

  // ── NTP handshake ──────────────────────────────────────────────────────────
  // Simulate 10–60 ms one-way network lag so the handshake has to work for real
  // when running on localhost. Over a real tunnel this block still runs but the
  // real network RTT dominates anyway.
  socket.on('sync_ping', ({ t0 }) => {
    const t1  = Date.now();
    const lag = 10 + Math.random() * 50;
    setTimeout(() => {
      socket.emit('sync_pong', { t0, t1, t2: Date.now() });
    }, lag);
  });

  // ── ready signal ───────────────────────────────────────────────────────────
  socket.on('ready', ({ name }) => {
    readyClients.set(socket.id, name);
    console.log(`[S] "${name}" ready  (${readyClients.size}/${TARGET_COUNT})`);

    if (readyClients.size >= TARGET_COUNT && !playFired) {
      playFired = true;
      const startAtServer = Date.now() + 2000;
      console.log(`[S] → playback_cmd  startAtServer = now + 2000 ms\n`);
      io.emit('playback_cmd', { startAtServer });
    }
  });

  // ── result aggregation ─────────────────────────────────────────────────────
  socket.on('result', ({ name, deltaMs }) => {
    results.set(name, deltaMs);
    const ok = Math.abs(deltaMs) <= 30;
    console.log(`[S] ${ok ? '✓' : '✗'} "${name}"  fired ${deltaMs >= 0 ? '+' : ''}${deltaMs.toFixed(1)} ms vs target`);

    if (results.size >= TARGET_COUNT) {
      const vals   = [...results.values()];
      const min    = Math.min(...vals);
      const max    = Math.max(...vals);
      const spread = max - min;
      const pass   = spread <= 30;
      console.log('');
      console.log('  ┌─────────────────────────────────────────────┐');
      for (const [n, d] of results) {
        console.log(`  │  ${n.padEnd(10)} : ${(d >= 0 ? '+' : '') + d.toFixed(1).padStart(7)} ms              │`);
      }
      console.log('  ├─────────────────────────────────────────────┤');
      console.log(`  │  spread between devices : ${spread.toFixed(1).padStart(6)} ms           │`);
      console.log(`  │  threshold              :   30.0 ms           │`);
      console.log(`  │  result                 : ${pass ? '✓ PASS' : '✗ FAIL'}                │`);
      console.log('  └─────────────────────────────────────────────┘');
      console.log('');
    }
  });

  socket.on('disconnect', () => {
    readyClients.delete(socket.id);
    console.log(`[S] - ${socket.id.slice(0, 6)} disconnected`);
  });
});

const PORT = process.env.PORT || 3001;
httpServer.listen(PORT, () => {
  console.log(`[server] ready on :${PORT}  (waiting for ${TARGET_COUNT} devices)`);
});
