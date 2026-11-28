const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

test('hoisted Expo tooling can resolve Router typed-route helpers', () => {
  // Export builds do not execute the dev server's typed-route generator.
  // Router must also resolve from the root Expo installation, not only app/.
  const fromExpo = createRequire(require.resolve('expo/package.json'));
  for (const helper of [
    'expo-router/_ctx-shared',
    'expo-router/internal/routing',
    'expo-router/internal/testing',
  ]) {
    assert.ok(fromExpo.resolve(helper));
  }
});
