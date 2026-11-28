'use strict';
/**
 * Multi-device timing sync test
 *
 * Each simulated phone has:
 *   - its own clock skew  (offset from server clock)
 *   - its own network lag profile  (independent jitter per device)
 *
 * Device profiles:
 *   Phone1: no skew,  40–80 ms one-way lag   (average Wi-Fi phone)
 *   Phone2: +150 ms skew,  80–160 ms lag     (slow network, drifted clock)
 *   Phone3: –80 ms skew,   20–40 ms lag      (fast network, clock slightly ahead)
 */
const { spawn } = require('child_process');
const path      = require('path');

const dir  = __dirname;
const node = process.execPath;

const DEVICES = [
  { name: 'Phone1', skew:    0, lagMin:  40, lagMax:  80 },
  { name: 'Phone2', skew:  150, lagMin:  80, lagMax: 160 },
  { name: 'Phone3', skew:  -80, lagMin:  20, lagMax:  40 },
];

function spawnLogged(args) {
  const child = spawn(node, args, { cwd: dir });
  child.stdout.on('data', d => process.stdout.write(d.toString()));
  child.stderr.on('data', d => process.stderr.write(d.toString()));
  return child;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function runClient(device) {
  return new Promise((resolve, reject) => {
    const args = [
      path.join(dir, 'client.js'),
      device.name,
      '--server=http://localhost:3001',
      `--lag-min=${device.lagMin}`,
      `--lag-max=${device.lagMax}`,
      ...(device.skew !== 0 ? [`--skew=${device.skew}`] : []),
    ];
    const child = spawnLogged(args);
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(`${device.name} exited ${code}`))));
  });
}

async function main() {
  console.log('=== multi-device timing sync test ===\n');
  console.log('Device profiles:');
  for (const d of DEVICES) {
    const skewStr = d.skew === 0 ? 'no skew' : `skew ${d.skew > 0 ? '+' : ''}${d.skew} ms`;
    console.log(`  ${d.name.padEnd(7)} lag ${String(d.lagMin).padStart(3)}–${String(d.lagMax).padEnd(3)} ms  ${skewStr}`);
  }
  console.log('');

  const server = spawnLogged([path.join(dir, 'server.js'), '--clients=3']);
  await sleep(400);

  await Promise.all(DEVICES.map(runClient));

  await sleep(500);
  server.kill();
  console.log('=== done ===');
}

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
