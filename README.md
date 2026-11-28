# AmpPhone

A synchronized multi-device distributed speaker system built with **React Native (Expo)** and **Node.js (Express + Socket.IO)** that keeps Spotify playback aligned across multiple phones.

## Architecture

- **`server/` (Node.js + TypeScript + Express + Socket.IO):**
  - `rooms.ts`: `Coordinator` room state machine (`idle → preparing → scheduled → playing / paused`) and `ApiBudget` rolling 30-second rate-limit tracker shared across rooms.
  - `sync.ts`: NTP-style `sync_ping → sync_pong` clock synchronization handler.
  - `types.ts`: Shared socket event and anchor payload types imported by both server and mobile client.
- **`app/` (Expo React Native + Expo Router):**
  - `useClockSync`: 8-sample NTP clock offset estimation, selecting the lowest-RTT sample and refreshing periodically.
  - `useSpotifyAuth`: PKCE OAuth flow via `expo-auth-session` with token refresh deduplication.
  - `PlaybackController` & `SpotifyClient`: Serialized, generation-gated async playback loop with 429 rate-limit backoff and drift correction.
- **`tests/`:** Node test runner integration suites (`sync.test.cjs`, `transport.test.cjs`, `startup-dependencies.test.cjs`).

## Quick Start

```bash
npm install
```

### Run Tests
```bash
npm test
```

### Start Server & Mobile App
```bash
# Terminal 1: Start Socket.IO coordinator server
npm run server

# Terminal 2: Start Expo client
cd app
cp .env.example .env
npx expo start
```
