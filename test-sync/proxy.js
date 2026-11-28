'use strict';
/**
 * Latency proxy — simulates a specific network path for one "device".
 *
 * Usage:  node proxy.js <listenPort> <minDelayMs> <maxDelayMs>
 *
 * Every chunk of data flowing in either direction is delayed by a random
 * amount in [minDelay, maxDelay] before being forwarded. This gives each
 * simulated device its own jittery network path to the server.
 *
 * The server always listens on 3001. Each proxy sits in front of it:
 *
 *   Phone1 → :4001 (40–80 ms)  → :3001 server
 *   Phone2 → :4002 (80–160 ms) → :3001 server
 *   Phone3 → :4003 (20–40 ms)  → :3001 server
 */
const net = require('net');

const listenPort = Number(process.argv[2]) || 4001;
const minDelay   = Number(process.argv[3]) || 40;
const maxDelay   = Number(process.argv[4]) || 80;
const TARGET_PORT = 3001;

function jitter() {
  return minDelay + Math.random() * (maxDelay - minDelay);
}

const server = net.createServer(clientSocket => {
  const upstream = net.createConnection({ port: TARGET_PORT, host: '127.0.0.1' });

  // client → server (with delay)
  clientSocket.on('data', chunk => {
    setTimeout(() => {
      if (!upstream.destroyed) upstream.write(chunk);
    }, jitter());
  });

  // server → client (with delay)
  upstream.on('data', chunk => {
    setTimeout(() => {
      if (!clientSocket.destroyed) clientSocket.write(chunk);
    }, jitter());
  });

  clientSocket.on('end',   () => upstream.end());
  upstream.on('end',       () => clientSocket.end());
  clientSocket.on('error', () => upstream.destroy());
  upstream.on('error',     () => clientSocket.destroy());
});

server.listen(listenPort, '127.0.0.1', () => {
  console.log(`[proxy :${listenPort}]  delay ${minDelay}–${maxDelay} ms  →  :${TARGET_PORT}`);
});
