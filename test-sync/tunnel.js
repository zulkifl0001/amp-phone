'use strict';
// Starts localtunnel on port 3001, prints the URL to stdout, then stays alive.
// Kill this process when the test is done.
const localtunnel = require('localtunnel');

(async () => {
  const tunnel = await localtunnel({ port: 3001 });
  // Print URL on its own line so it's easy to parse
  console.log('TUNNEL_URL=' + tunnel.url);
  tunnel.on('error', err => console.error('[tunnel] error:', err.message));
  tunnel.on('close', () => {
    console.error('[tunnel] closed unexpectedly');
    process.exit(1);
  });
  // Keep the Node.js event loop alive so the tunnel stays open.
  setInterval(() => {}, 30000);
})();
