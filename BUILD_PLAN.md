# BUILD PLAN — Synchronized Multi-Device Audio (working name TBD)

> Historical plan. The current implementation uses Spotify Web API and the
> protocol-2 coordinator/controller described in ARCHITECTURE.md. Native App
> Remote is still a future adapter; use ARCHITECTURE.md for current behavior,
> commands, limitations and phone-validation steps.

> Build phase by phase, in order. Stop after each phase and confirm acceptance
> criteria pass before continuing. The hard part is timing sync (Phase 2) — get
> that right before touching Spotify.

---

## 1. What we're building

A native mobile app that turns several phones into one synchronized speaker. A
**host** opens a room and shares a link; **guests** join on their own phones.
Everyone plays the same Spotify track at the same instant via the Spotify app
on their device (the "AmpMe" experience).

The whole thing lives or dies on **timing synchronization**: two devices drifting
more than ~30 ms sounds like an echo instead of unified sound.

---

## 2. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend | **React Native (Expo)** | EAS Development Build — NOT plain Expo Go |
| Navigation | **expo-router** | File-based routing, deep link support |
| Real-time | **socket.io-client** | Persistent WebSocket between devices + server |
| Server | **Node.js + Express + Socket.IO** | Room manager, clock reference, broadcast hub |
| Auth | **expo-auth-session (PKCE)** | Per-user Spotify login via deep link callback |
| Playback | **react-native-spotify-remote** | Wraps Spotify Remote SDK; controls the Spotify app |
| State | In-memory (server) | No database needed for v1 |
| Build | **EAS Build** | `eas build --profile development` for dev client |
| Hosting | **Render / Railway / Fly.io** | Must support persistent WebSockets — NOT Vercel serverless |

Use TypeScript on both client and server.

### External prerequisites (human must provide)
- A **Spotify Developer app** → `CLIENT_ID`, a deep-link redirect URI
  (`com.yourname.amphoneapp://auth`), and the app **Bundle ID / Package Name**
  registered in the Spotify Developer Dashboard.
- Every test user needs **Spotify app installed** and **Spotify Premium** (the
  Remote SDK requires both — it controls the Spotify app, it does not stream
  independently).
- Spotify dev mode allows up to **25 test users** (as of 2025) — fine for v1.
- An **Expo account** + EAS CLI installed globally: `npm install -g eas-cli`.

---

## 3. Repo structure

```
/
├── BUILD_PLAN.md
├── package.json             (workspaces: app + server)
├── /server
│   ├── src/
│   │   ├── index.ts         Express + Socket.IO bootstrap
│   │   ├── rooms.ts         room/session state (in-memory)
│   │   ├── sync.ts          server side of clock handshake (stamps t1 and t2)
│   │   └── types.ts         shared socket event/payload types
│   └── tsconfig.json
└── /app
    ├── app.json             (Expo config — bundle ID lives here)
    ├── eas.json             (build profiles: development, preview, production)
    ├── app/                 (expo-router screens)
    │   ├── index.tsx        Landing: create or join room
    │   ├── host/
    │   │   └── [roomId].tsx Host room screen
    │   └── guest/
    │       └── [roomId].tsx Guest room screen
    ├── src/
    │   ├── sync/
    │   │   ├── clockSync.ts NTP-style handshake
    │   │   └── scheduler.ts skip-ahead start + drift correction
    │   ├── spotify/
    │   │   ├── auth.ts      expo-auth-session PKCE flow
    │   │   ├── api.ts       Spotify Web API calls (track search, state)
    │   │   └── remote.ts    react-native-spotify-remote wrapper
    │   └── net/
    │       └── socket.ts    Socket.IO client + event handlers
    └── tsconfig.json
```

---

## 4. The sync algorithm

**Handshake (NTP-style) — run on connect and every ~30 s:**
- Device records `t0` (local ms) before emitting `sync_ping`.
- Server records `t1 = Date.now()` on receipt, records `t2 = Date.now()` just
  before sending `sync_pong { t0, t1, t2 }`. (Use two separate timestamps —
  do NOT assume `t2 === t1`.)
- Device records `t3` (local ms) on receipt.
- Compute per sample:
  - `delay  = ((t3 - t0) - (t2 - t1)) / 2`
  - `offset = ((t1 - t0) + (t2 - t3)) / 2`  ← positive means server is ahead of local
- Take **8 samples**, keep the one with the **lowest delay**.
- Store `offset`. Conversions:
  - `serverTime = localTime + offset`
  - `localTime  = serverTime - offset`

**Scheduled start (the "skip ahead" trick):**
- Host names a start moment in server time: `startAtServer = serverNow + 1500 ms`.
- Each device converts: `localStart = startAtServer - offset`.
- Device waits until `Date.now() >= localStart`, then calls
  `remote.seekTo(positionMs)` and `remote.play()`.

**Drift correction loop (~every 1 s):**
```
serverNow  = Date.now() + offset
expected   = hostStartPosition + (serverNow - hostStartServerTime)
actual     = (await remote.getPlayerState()).playbackPosition
if |actual - expected| > 50 ms → remote.seekTo(expected)
```

---

## 5. Socket event contract (define in `server/src/types.ts`, share with client)

| Event | Direction | Payload | Purpose |
|---|---|---|---|
| `join_room` | client → server | `{ roomId, role, name }` | enter a room |
| `room_state` | server → client | `{ members[], hostId }` | current room roster |
| `sync_ping` | client → server | `{ t0 }` | start a handshake sample |
| `sync_pong` | server → client | `{ t0, t1, t2 }` | server timestamps reply |
| `host_play` | client → server | `{ trackUri, positionMs, startAtServer }` | host starts a track |
| `host_pause` | client → server | `{}` | host stops the room |
| `playback_cmd` | server → client | `{ trackUri, positionMs, startAtServer }` | relay to all members |
| `pause_cmd` | server → client | `{}` | relay pause to all members |

---

## 6. Build phases (do in order; stop at each checkpoint)

### Phase 0 — Scaffold + EAS setup
- Set up the monorepo (npm workspaces): `app` (Expo + React Native + TS) and
  `server` (Express + Socket.IO + TS).
- Configure `app.json` with your bundle ID (e.g. `com.yourname.amphoneapp`).
- Configure `eas.json` with a `development` build profile.
- Run `eas build --profile development --platform ios` (or `android`) to produce
  the dev-client binary. Install it on each test device.
- One command starts both dev server and API server (`concurrently`).
- **Acceptance:** dev-client binary opens on a physical device; app loads a blank
  screen; Socket.IO connection established and server logs the connection.

### Phase 1 — Rooms & connection
- Server: create/join rooms in memory, track members and the host, broadcast
  `room_state` on join/leave, handle disconnects.
- Client: Landing screen → "Create room" (becomes host) or "Join room" (guest via
  `roomId` in a deep link). Show the live member list.
- **Acceptance:** two physical devices (dev clients); one creates a room, the
  other joins via the shared link; both see each other in the roster in real time.

### Phase 2 — Clock sync (THE CRITICAL PHASE)
- Implement `sync_ping`/`sync_pong` with two server timestamps (`t1`, `t2`).
- Port the handshake + offset math into `src/sync/clockSync.ts`.
- On join, each client runs 8 samples and stores its offset.
- Build a debug panel showing each device's measured offset and delay.
- Implement `scheduler.ts` with a **test fire**: host picks `startAtServer`,
  every device logs the true delta between when it fired and the target.
- **Acceptance:** with two real devices on the same network, the test-fire spread
  between devices is **< 30 ms** consistently. Log it. Do not proceed until this holds.

### Phase 3 — Spotify auth
- Implement PKCE in `spotify/auth.ts` using `expo-auth-session`.
- Redirect URI must be the deep link scheme registered in `app.json`:
  `com.yourname.amphoneapp://auth`.
- Required scopes: `app-remote-control`, `user-read-playback-state`,
  `user-modify-playback-state`.
- After receiving the access token, connect the Remote SDK:
  `SpotifyRemote.connect(accessToken)`.
- Implement token refresh before expiry.
- **Acceptance:** host and one guest each complete login; `SpotifyRemote.isConnectedAsync()`
  returns true on both; both show distinct Spotify profile display names.

### Phase 4 — Spotify playback + sync
- `spotify/remote.ts`: wrap `remote.playUri(trackUri, { startPosition: positionMs })`,
  `remote.seekTo(positionMs)`, `remote.getPlayerState()`, `remote.pause()`.
- Wire it together: host picks a track → emits `host_play` with
  `startAtServer = serverNow + 1500` → server relays `playback_cmd` → each device
  converts to local time, waits, then calls `seekTo(positionMs)` + `play()`.
- Implement the drift correction loop (~1 s) from section 4.
- **Acceptance:** two phones with Spotify Premium, same room, host hits play →
  both play the same track and stay within ~100–200 ms; pausing the host pauses both.

### Phase 5 — Polish
- Host handoff if the host leaves.
- Reconnect handling: re-run clock handshake on reconnect; rejoin room using stored
  `roomId` (persist across app background/foreground cycles).
- Periodic re-sync (re-run handshake every ~30 s).
- Shareable room link / QR code for joining.
- **Acceptance:** a 3+ phone session survives a guest dropping and rejoining and
  stays in sync.

---

## 7. Known constraints / gotchas

- **Spotify app required** — `react-native-spotify-remote` wraps the Spotify
  Remote SDK, which controls the Spotify app running in the background. Users
  must have Spotify installed. It does not stream audio independently.
- **Premium required for every user** — the Remote SDK won't control playback on
  free accounts.
- **EAS build required** — `react-native-spotify-remote` uses native modules and
  cannot run in plain Expo Go. Each test device needs the dev-client binary installed.
- **Sync target is ~100–200 ms for Path A** — the Remote SDK adds a round-trip
  through the Spotify app process on top of network sync. Tighter sync (~5–20 ms)
  requires Path B (self-hosted audio via expo-av), which can be added later.
- **25 test users** in Spotify dev mode until app passes quota review.
- **Do not relay Spotify audio through the server** — Spotify ToS violation; only
  control commands travel over the socket.

---

## 8. Definition of done (v1)

Three phones with the Spotify app and Spotify Premium join a room from a shared
link, play the same track together within ~100–200 ms, with host play/pause
controlling all devices and automatic drift correction keeping them aligned over
a full song.
