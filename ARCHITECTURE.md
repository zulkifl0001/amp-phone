# AmpPhone synchronization (protocol 2)

React Native and Socket.IO are retained. Spotify Web API remains the playback
backend. App Remote is a future adapter, not part of this implementation.

## Components

- Server Coordinator: owns room identity, host election, session epoch/revision,
  readiness and a timestamped host playback anchor.
- PlaybackController: a React-independent, serialized per-phone loop. Handles
  preparation, commands, observations, alignment and recovery.
- PlaybackAdapter: prepare/observe/play/seek/pause. SpotifyClient implements it,
  pins the selected active Spotify device and applies request deadlines/backoff.
- Hooks: connect React to the coordinator/controller; no playback scheduling in
  UI components.
- Clock synchronization: eight correlated samples, minimum network RTT,
  monotonic elapsed time, timeouts and reconnect/foreground refresh.

## Flow

1. Open Spotify on each phone and select playback on that phone. Connect accounts.
2. The host plays a song and taps Sync. Its observed track and timeline become
   the room reference. The host is not restarted.
3. Coordinator increments revision and asks all connected members to prepare.
   Each checks auth, device and clock, then acknowledges readiness. A paused
   guest still needs Spotify to expose a valid player/device.
4. With every connected member ready and a fresh host anchor, the coordinator
   announces a start one second ahead. This is a command scheduling deadline,
   not a guarantee of simultaneous audible onset.
5. Guests load the desired track, or correct their existing playback. Targets
   are recalculated immediately before the HTTP request using the latest host
   anchor plus the estimated command delay. Host audio continues unchanged.
6. One loop per phone shares observations for UI, host broadcasts and correction.
   Startup checks use a 1.2-second interval after commands (2 seconds during
   preparation); stable guests back off to 4 seconds, host to 2 seconds.
   Requests take time and shared budget/backoff can extend these intervals.
7. Three acceptable samples are required for estimated alignment. Combined
   uncertainty must be <=400 ms; the correction threshold is max(180 ms,
   combined uncertainty). This is intentionally conservative cloud-state
   feedback, not a claim of inaudible or sample-accurate synchronization.

## Recovery and ordering

Every control observation/ack carries epoch + revision. An epoch changes when
a room is recreated. New tracks, substantial host timeline changes and new
participants trigger preparation. Old revision messages are rejected.

Client generations discard obsolete async results. Commands are serialized.
An already-dispatched Spotify command cannot be recalled; after it completes,
the controller reconciles the newest desired state (including Pause).
Spotify can also apply cloud commands asynchronously after HTTP completion.

Socket reconnect reuses the session-local member identity and receives current
room state. Disconnect reserves membership for 20 seconds; after expiry or
explicit Leave, a connected guest becomes host and supplies a fresh anchor.
Host controls derive from server host identity, not the route name.
Identity survives network reconnects, not app process termination.

An unready connected guest blocks a new start rather than silently being skipped.
All phones should keep AmpPhone in the foreground. Backgrounding invalidates
clock readiness; returning refreshes it. Background Spotify playback can continue,
but continuous correction while AmpPhone is suspended is not guaranteed.

## Spotify limitations and request budget

The observed HTTP midpoint is only an estimate of sample time, with half RTT
plus a 100 ms uncertainty floor. Spotify's timestamp is not treated as the time
of progress_ms. Command-to-playhead delay is estimated from HTTP and subsequent
position observations, not measured from physical audio.

The server grants up to SPOTIFY_REQUESTS_PER_30S requests (default 60) across
connected rooms in a rolling window. This is our adjustable conservative budget,
not an assertion of Spotify's quota. 429 Retry-After is shared with the server.
Exhaustion pauses requests rather than causing a retry burst.

Use one coordinator process for this prototype. Horizontal scaling needs shared
room state and an app-wide budget in Redis or equivalent; no such infrastructure
was added. Room codes/member identities are prototype access mechanisms, not
production account authorization.

Fresh track identity and duration are checked before seeks. Track-end targets
wait for the next host track instead of accidentally advancing a Spotify queue.
Changing the active Spotify device causes recovery; switch Spotify back to the
displayed selected device.

## Running and validating

The app uses Expo SDK 57 (expo ~57.0.23), React 19.2.3 and React Native
0.86.3. Use an SDK 57-compatible Expo Go. After upgrading, stop any old Metro
process and restart with a cleared cache. In two separate Windows CMD windows:

    cd /d "C:\Users\zulkifl\Documents\Codex\AmpPhone"
    npm run dev --workspace=server

    cd /d "C:\Users\zulkifl\Documents\Codex\AmpPhone"
    npm run start --workspace=app -- --clear --go

Keep both windows open and scan the Expo QR code on your phone. For a browser
preview, use `npm run web --workspace=app -- --clear` in the second window.
The root package overrides keep React, React DOM, React Native and SVG on the
same SDK-compatible versions across workspaces; update them with future SDK upgrades.
Expo Router is also a root development dependency because the hoisted Expo CLI's
typed-route generator imports Router helpers from its own package location.
Keep this version aligned with app/package.json. The startup dependency regression
test covers this resolution path; export-only checks do not exercise it.

Run from the repository root:

    npm test
    npm run typecheck
    npm run build --workspace=server
    npm run dev

The server and every phone must use this version together. Protocol 1 clients
are incompatible. Set app/.env with EXPO_PUBLIC_SERVER_URL (a reachable server
address, not localhost on a physical phone) and EXPO_PUBLIC_SPOTIFY_CLIENT_ID.
Existing OAuth redirect configuration still applies.

Tests use fake Spotify operations and actual local Socket.IO connections.
They cover stale replies, readiness, large offsets, track identity, Pause races,
budget/backoff and reconnect/host handoff. The old test-sync/ tools only measure
clock/timer behavior and do not validate Spotify audio alignment.

For device validation, use two distinct Spotify accounts and phone speakers:

1. Record host + guest audio together while joining a playing song. Capture
   initial skew and time until it becomes inaudible over repeated cold/warm runs.
2. Compare the development [sync] logs (request time, estimated latency, drift,
   uncertainty, revision) against the recording. Logs contain no access tokens.
3. Test pause during startup, repeated Sync, a song change near track end, Wi-Fi
   disconnect/reconnect and leaving the host.
4. Repeat with three to five phones and inspect budget waits/429s. Do not tune
   the controller to seek on noise simply to make the displayed offset smaller.

Physical two-phone tests are required before claiming a particular synchronization
accuracy or startup-time improvement. Native App Remote can replace the adapter
without replacing the coordinator; truly scheduled audio output requires an
engine that directly controls playable audio and device output timing.
