'use strict';
// Spawns the server, then two clients, prints all output, and exits.
const { spawn } = require('child_process');
const path      = require('path');

const dir  = __dirname;
const node = process.execPath;

function run(label, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, args, { cwd: dir });
    child.stdout.on('data', d => process.stdout.write(`${d}`));
    child.stderr.on('data', d => process.stderr.write(`${d}`));
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(`${label} exited ${code}`))));
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  console.log('=== timing sync test ===\n');

  // Start server
  const server = spawn(node, [path.join(dir, 'server.js')], { cwd: dir });
  server.stdout.on('data', d => process.stdout.write(`${d}`));
  server.stderr.on('data', d => process.stderr.write(`${d}`));

  // Give it a moment to bind the port
  await sleep(500);

  // Run two clients concurrently:
  //   A — no clock skew (clean device)
  //   B — 200 ms behind server (simulates a phone with a drifted clock)
  await Promise.all([
    run('A', [path.join(dir, 'client.js'), 'A']),
    run('B', [path.join(dir, 'client.js'), 'B', '--skew=200']),
  ]);

  await sleep(300);  // let server print the summary
  server.kill();
  console.log('\n=== done ===');
}

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
