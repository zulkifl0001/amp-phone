const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, transpileOnly: true, compilerOptions: { module: 'commonjs', moduleResolution: 'node', target: 'ES2020', esModuleInterop: true } });
const { Coordinator, ApiBudget } = require('../server/src/rooms.ts');
const { PlaybackController } = require('../app/src/playback/PlaybackController.ts');
const { SpotifyClient } = require('../app/src/services/SpotifyClient.ts');
const { RetryableError } = require('../app/src/playback/PlaybackAdapter.ts');
const track = { uri: 'spotify:track:abc123', name: 'Test', artist: 'Test', albumArt: null, durationMs: 180000, positionMs: 10000 };
const host = 'host_abcdefghijk';
const guest = 'guest_abcdefghijk';
const join = (id, role) => ({ roomId: 'ABCDEF', memberId: id, role, name: id });
const anchor = (time = 100000, pos = 10000) => ({ track, atServerTime: time, positionMs: pos, uncertaintyMs: 100, isPlaying: true });
const version = room => ({ epoch: room.session.epoch, revision: room.session.revision });

test('coordinator waits for every connected phone and a fresh host anchor', () => {
  let now = 100000;
  const c = new Coordinator(() => now);
  const room = c.join(join(host, 'host'), 'h');
  c.join(join(guest, 'guest'), 'g');
  c.observe(room, anchor(), true);
  const old = version(room);
  c.ready(room, host, 'Host phone');
  assert.equal(room.session.phase, 'preparing');
  now += 6000;
  c.ready(room, guest, 'Guest phone');
  assert.equal(room.session.phase, 'preparing');
  c.observe(room, anchor(now, 16000));
  assert.equal(room.session.phase, 'scheduled');
  assert.equal(room.session.startAtServer, now + 1000);
  c.pause(room);
  assert.equal(c.matches(room, old), false);
  assert.equal(room.session.phase, 'paused');
});

test('reconnect preserves host identity; permanent departure promotes a guest', () => {
  const c = new Coordinator(() => 100000);
  const room = c.join(join(host, 'host'), 'h');
  c.join(join(guest, 'guest'), 'g');
  c.observe(room, anchor(), true);
  c.disconnect('h');
  assert.equal(room.hostId, host);
  c.join(join(host, 'host'), 'h2');
  assert.equal(c.find('h'), null);
  assert.equal(c.find('h2').member.id, host);
  c.remove('ABCDEF', host);
  assert.equal(room.hostId, guest);
  assert.equal(room.members.get(guest).role, 'host');
  assert.equal(room.session.anchor, null);
});

test('new track resets readiness; stale and invalid anchors cannot overwrite timeline', () => {
  let now = 100000; const c = new Coordinator(() => now);
  const room = c.join(join(host, 'host'), 'h');
  c.observe(room, anchor(), true); c.ready(room, host, 'phone');
  const revision = room.session.revision;
  now += 2000;
  c.observe(room, { ...anchor(now, 0), track: { ...track, uri: 'spotify:track:other' } });
  assert.equal(room.session.revision, revision + 1);
  assert.equal(room.members.get(host).ready, false);
  c.observe(room, anchor(100000));
  assert.equal(room.session.anchor.track.uri, 'spotify:track:other');
  c.observe(room, { ...anchor(now + 1), positionMs: NaN });
  assert.equal(room.session.anchor.track.uri, 'spotify:track:other');
});

test('global budget and Spotify backoff apply across clients', () => {
  let now = 0; const budget = new ApiBudget(() => now, 2);
  assert.equal(budget.take().retryAfterMs, 0); assert.equal(budget.take().retryAfterMs, 0);
  assert.equal(budget.take().retryAfterMs, 30000);
  now = 30000; assert.equal(budget.take().retryAfterMs, 0);
  budget.backoff(5000); assert.equal(budget.take().retryAfterMs, 5000);
});

function harness({ isHost = false, playing = true, sameTrack = true, lag = 1000 } = {}) {
  let now = 100000; let lastView;
  let playerStart = now; let playerPos = 10000 - lag;
  const calls = []; const events = [];
  let onObserve = null; let onPlay = null;
  const observation = () => ({ track: sameTrack ? track : { ...track, uri: 'spotify:track:other' },
    positionMs: playerPos + (playing ? now - playerStart : 0), isPlaying: playing,
    deviceId: 'device', deviceName: 'Phone', sampledAt: now, uncertaintyMs: 100, requestMs: 100 });
  const adapter = {
    prepare: async () => { calls.push('prepare'); return observation(); },
    observe: async () => { calls.push('observe'); return onObserve ? onObserve() : observation(); },
    play: async (_uri, p) => { calls.push('play'); const pos = typeof p === 'function' ? p() : p;
      if (onPlay) await onPlay();
      now += 200; playerStart = now; playerPos = pos; playing = true; sameTrack = true; return 200; },
    seek: async p => { calls.push('seek'); const pos = typeof p === 'function' ? p() : p;
      now += 200; playerStart = now; playerPos = pos; return 200; },
    pause: async () => { calls.push('pause'); playing = false; return 100; },
  };
  const c = new Coordinator(() => now);
  const room = c.join(join(host, 'host'), 'h'); c.join(join(guest, 'guest'), 'g');
  c.observe(room, anchor(), true);
  c.ready(room, host, 'H'); c.ready(room, guest, 'G');
  room.session.startAtServer = now; room.session.phase = 'playing';
  const controller = new PlaybackController({ memberId: isHost ? host : guest, adapter, now: () => now, autoRun: false,
    emit: (event, payload) => events.push({ event, payload }), onChange: view => { lastView = view; } });
  const update = () => controller.update(c.state(room), { offset: 0, uncertaintyMs: 10, measuredAt: now }, true);
  update();
  return { controller, adapter, room, c, calls, events, update, get view() { return lastView; },
    get now() { return now; }, advance: ms => { now += ms; },
    setObserve: fn => { onObserve = fn; }, setPlay: fn => { onPlay = fn; }, observation };
}

test('startup corrects a large offset immediately, not after ten seconds', async () => {
  const h = harness(); await h.controller.tick();
  assert.deepEqual(h.calls, ['prepare', 'seek']);
  assert.equal(h.view.status, 'aligning');
  assert.ok(h.now < 101000);
});

test('host is observed but never restarted or sought when syncing guests', async () => {
  const h = harness({ isHost: true }); await h.controller.tick();
  h.advance(2000); await h.controller.tick();
  assert.equal(h.calls.includes('seek'), false);
  assert.equal(h.calls.includes('play'), false);
  assert.ok(h.events.some(e => e.event === 'host_observation'));
});

test('no commands without a ready clock', async () => {
  const h = harness();
  h.controller.update(h.c.state(h.room), null, true);
  await h.controller.tick();
  assert.deepEqual(h.calls, []);
  assert.equal(h.view.status, 'preparing');
});

test('late state response after pause cannot send an obsolete seek', async () => {
  const h = harness({ lag: 0 }); await h.controller.tick();
  let resolve; h.setObserve(() => new Promise(r => { resolve = r; }));
  const pending = h.controller.tick();
  h.c.pause(h.room); h.update();
  resolve({ ...h.observation(), positionMs: 0 }); await pending;
  assert.equal(h.calls.includes('seek'), false);
  await h.controller.tick(); assert.ok(h.calls.includes('pause'));
  assert.equal(h.view.status, 'paused');
});

test('in-flight play finishes before newest pause; stale completion cannot mark playing', async () => {
  const h = harness({ playing: false });
  let resolve; h.setPlay(() => new Promise(r => { resolve = r; }));
  const pending = h.controller.tick();
  // prepare resolves, then play is invoked.
  await new Promise(r => setImmediate(r));
  h.c.pause(h.room); h.update(); resolve(); await pending;
  assert.notEqual(h.view.status, 'playing');
  await h.controller.tick();
  assert.equal(h.calls.at(-1), 'pause'); assert.equal(h.view.status, 'paused');
});

test('track mismatch loads correct track instead of seeking the wrong track', async () => {
  const h = harness({ sameTrack: false }); await h.controller.tick();
  assert.ok(h.calls.includes('play')); assert.equal(h.calls.includes('seek'), false);
});

test('offset above five seconds is recovered instead of ignored forever', async () => {
  const h = harness({ lag: 6500 }); await h.controller.tick();
  assert.ok(h.calls.includes('seek'));
});

test('old host anchor and track boundary prevent unsafe correction', async () => {
  const h = harness(); h.advance(10000); h.update(); await h.controller.tick();
  assert.equal(h.calls.includes('seek'), false);
  const second = harness();
  second.room.session.anchor = { ...anchor(second.now), positionMs: track.durationMs - 50 };
  second.update(); await second.controller.tick();
  assert.equal(second.calls.includes('seek'), false);
});

test('alignment requires repeated observations and small uncertainty', async () => {
  const h = harness({ lag: 0 });
  await h.controller.tick(); assert.equal(h.view.status, 'aligning');
  h.advance(1200); await h.controller.tick(); assert.equal(h.view.status, 'aligning');
  h.advance(1200); await h.controller.tick(); assert.equal(h.view.status, 'playing');
});

test('Spotify adapter pins device and evaluates target after budget wait', async () => {
  const previous = global.fetch; let now = 100000; const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    if (options?.method === 'PUT') return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ device: { id: 'phone42', name: 'Test phone' }, progress_ms: 1000,
      is_playing: true, item: { ...track, type: 'track', duration_ms: track.durationMs, artists: [], album: {} } }));
  };
  try {
    const adapter = new SpotifyClient(async () => 'fake', () => now, async () => { now += 100; });
    await adapter.prepare();
    await adapter.seek(() => now);
    assert.match(requests.at(-1).url, /position_ms=100200&device_id=phone42/);
  } finally { global.fetch = previous; }
});

test('429 propagates Retry-After to shared budget and stops immediate retry', async () => {
  const previous = global.fetch; let requests = 0; let backoff = 0;
  global.fetch = async () => { requests++; return new Response('', { status: 429, headers: { 'Retry-After': '12' } }); };
  try {
    const adapter = new SpotifyClient(async () => 'fake', () => 0, async () => {}, ms => { backoff = ms; });
    await assert.rejects(adapter.prepare(), RetryableError);
    await assert.rejects(adapter.prepare(), RetryableError);
    assert.equal(requests, 1); assert.equal(backoff, 12000);
  } finally { global.fetch = previous; }
});

test('prepared guest dispatches at deadline without another cloud read', async () => {
  const h = harness({ sameTrack: false });
  h.room.session.phase = 'preparing'; h.update();
  await h.controller.tick();
  assert.deepEqual(h.calls, ['prepare']);
  h.room.session.phase = 'scheduled'; h.room.session.startAtServer = h.now + 1000; h.update();
  const delay = await h.controller.tick();
  assert.deepEqual(h.calls, ['prepare']);
  h.advance(delay); await h.controller.tick();
  assert.deepEqual(h.calls, ['prepare', 'play']);
});

test('controller permits only one observation in flight', async () => {
  const h = harness({ lag: 0 }); await h.controller.tick();
  let resolve; h.setObserve(() => new Promise(r => { resolve = r; }));
  const pending = h.controller.tick();
  await h.controller.tick();
  assert.equal(h.calls.filter(c => c === 'observe').length, 1);
  resolve(h.observation()); await pending;
});

test('a pause invalidated while acquiring budget is never dispatched', async () => {
  const previous = global.fetch; let current = true; let revoke = false; const methods = [];
  global.fetch = async (_url, options) => {
    methods.push(options.method ?? 'GET');
    return new Response(JSON.stringify({ device: { id: 'one' }, progress_ms: 0, is_playing: true }));
  };
  try {
    const adapter = new SpotifyClient(async () => 'fake', () => 0, async () => { if (revoke) current = false; });
    await adapter.prepare(); revoke = true;
    await assert.rejects(adapter.pause(() => current), RetryableError);
    assert.deepEqual(methods, ['GET']);
  } finally { global.fetch = previous; }
});

test('switching active Spotify devices cannot silently retarget the adapter', async () => {
  const previous = global.fetch; let device = 'one';
  global.fetch = async () => new Response(JSON.stringify({ device: { id: device }, progress_ms: 0, is_playing: true }));
  try {
    const adapter = new SpotifyClient(async () => 'fake');
    await adapter.prepare(); device = 'two';
    await assert.rejects(adapter.observe(), /moved to another device/);
    await assert.rejects(adapter.prepare(), /moved to another device/);
  } finally { global.fetch = previous; }
});
