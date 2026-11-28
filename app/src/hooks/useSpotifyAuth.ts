/**
 * useSpotifyAuth
 *
 * Manages the full Spotify OAuth PKCE lifecycle:
 *   - Opens the Spotify login browser via expo-auth-session
 *   - Exchanges the auth code for access + refresh tokens
 *   - Auto-refreshes the token when it's about to expire
 *   - Exposes a ready-to-use SpotifyClient instance
 *
 * Required env var: EXPO_PUBLIC_SPOTIFY_CLIENT_ID
 *
 * Token is cached at module level so it survives navigation
 * (component unmount/remount) within the same app session.
 */

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  useAuthRequest,
  makeRedirectUri,
  exchangeCodeAsync,
  ResponseType,
} from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { SpotifyClient } from '../services/SpotifyClient';
import { getSocket } from '../net/socket';
import { localNow } from './useClockSync';
import { RetryableError } from '../playback/PlaybackAdapter';

// Required so the browser closes automatically on iOS after OAuth completes.
WebBrowser.maybeCompleteAuthSession();

// ── Spotify OAuth endpoints ──────────────────────────────────────────────────

const DISCOVERY = {
  authorizationEndpoint: 'https://accounts.spotify.com/authorize',
  tokenEndpoint:         'https://accounts.spotify.com/api/token',
};

const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
];

// ── Token shape ──────────────────────────────────────────────────────────────

interface TokenState {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // local epoch ms
}

// ── Module-level token cache ─────────────────────────────────────────────────
// Survives component unmount/remount (navigation) within the same app session.
let _cachedToken: TokenState | null = null;

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useSpotifyAuth() {
  const clientId = process.env.EXPO_PUBLIC_SPOTIFY_CLIENT_ID ?? '';

  // Redirect URI is scheme-based in prod, exp:// in Expo Go — auto-detected.
  const redirectUri = makeRedirectUri({ scheme: 'amphoneapp', path: 'auth' });

  // Log once so the user knows what to paste into the Spotify Dashboard.
  useEffect(() => {
    if (__DEV__) console.log('[Spotify] Redirect URI →', redirectUri);
  }, [redirectUri]);

  // ── expo-auth-session PKCE request ──────────────────────────────────────

  const [request, response, promptAsync] = useAuthRequest(
    {
      clientId,
      scopes: SCOPES,
      redirectUri,
      responseType: ResponseType.Code,
      usePKCE: true,
    },
    DISCOVERY,
  );

  // ── token state — initialised from module-level cache ────────────────────

  const [token, setTokenState] = useState<TokenState | null>(_cachedToken);
  // Ref always mirrors state so async callbacks see the latest value.
  const tokenRef = useRef<TokenState | null>(_cachedToken);
  const refreshRef = useRef<Promise<string> | null>(null);

  function setToken(t: TokenState | null) {
    _cachedToken    = t;          // persist across navigation
    tokenRef.current = t;
    setTokenState(t);
  }

  // ── exchange code → tokens when OAuth completes ──────────────────────────

  useEffect(() => {
    if (response?.type !== 'success') return;

    exchangeCodeAsync(
      {
        clientId,
        code: response.params.code,
        redirectUri,
        extraParams: { code_verifier: request!.codeVerifier! },
      },
      DISCOVERY,
    )
      .then(result => {
        setToken({
          accessToken:  result.accessToken,
          refreshToken: result.refreshToken ?? '',
          expiresAt:    Date.now() + (result.expiresIn ?? 3600) * 1000,
        });
      })
      .catch(err => console.error('[Spotify] Token exchange failed:', err));
  }, [response]);

  // ── token getter (auto-refreshes) ────────────────────────────────────────

  const getToken = useCallback(async (): Promise<string> => {
    const t = tokenRef.current;
    if (!t) throw new Error('Not authenticated with Spotify');

    // Still valid for at least 60 s — return as-is.
    if (Date.now() < t.expiresAt - 60_000) return t.accessToken;

    if (refreshRef.current) return refreshRef.current;
    const refresh = async () => {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 8_000);
    try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      signal: abort.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'refresh_token',
        refresh_token: t.refreshToken,
        client_id:     clientId,
      }).toString(),
    });

    if (!res.ok) throw new Error(`[Spotify] Refresh failed: ${res.status}`);
    const data = await res.json();

    const next: TokenState = {
      accessToken:  data.access_token,
      refreshToken: data.refresh_token ?? t.refreshToken,
      expiresAt:    Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    setToken(next);
    return next.accessToken;
    } finally { clearTimeout(timeout); }
    };
    refreshRef.current = refresh();
    try { return await refreshRef.current; }
    finally { refreshRef.current = null; }
  }, [clientId]);

  // ── SpotifyClient — derived via useMemo so it's available on the same ────
  // ── render cycle as the token (useRef+useEffect would be one cycle late) ──

  const client = useMemo(
    () => (token ? new SpotifyClient(getToken, localNow, async () => {
      const socket = getSocket();
      if (!socket.connected) throw new RetryableError('Reconnecting to room…');
      const slot = await new Promise<{ retryAfterMs: number }>((resolve, reject) => {
        socket.timeout(2_000).emit('api_slot', (error: Error | null, value: { retryAfterMs: number }) => {
          if (error) reject(new RetryableError('Room coordinator did not respond'));
          else resolve(value);
        });
      });
      if (slot.retryAfterMs > 0) throw new RetryableError('Waiting for playback request budget', slot.retryAfterMs + 100 + Math.random() * 300);
    }, retryAfterMs => getSocket().emit('api_backoff', { retryAfterMs })) : null),
    // Re-create only when auth status flips, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [!!token],
  );

  // ── public API ───────────────────────────────────────────────────────────

  return {
    /** True once the access token has been obtained. */
    isAuthenticated: token !== null,
    /** Opens the Spotify login browser. */
    login: () => promptAsync(),
    /** Ready-to-use API wrapper, null while not authenticated. */
    client,
    /** Expose the redirect URI so it can be shown in __DEV__ UI if needed. */
    redirectUri,
  };
}
