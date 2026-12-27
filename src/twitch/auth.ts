// Twitch OAuth — device-code flow, token exchange, refresh, storage.
//
// **Dormant at runtime (§15-14, §8).** Nothing in the request path imports this file: there is no
// chat layer, so the only consumer is `scripts/twitch-auth.ts`, which the player runs by hand. It
// is kept because the plumbing works and a chat layer is the obvious next feature — deleting it
// would mean rebuilding the device flow and the 0600 atomic write from scratch if that ever happens.
//
// Ported from the reference project's `src/twitch/auth.ts`. The storage discipline is what makes
// it safe to keep: the token file is written to a temp path, chmodded to 0600, then renamed, so a
// half-written token never sits in `data/` where a reader could pick it up.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface AuthData {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  scopes: string[];
  obtainedAt: number;
  expiresAt: number;
  userId?: string;
  login?: string;
}

export interface ValidateResult {
  clientId: string;
  login: string;
  userId: string;
  scopes: string[];
  expiresIn: number;
}

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceTokenResult {
  accessToken: string;
  refreshToken: string;
  scopes: string[];
  expiresIn: number;
}

const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const DEVICE_URL = 'https://id.twitch.tv/oauth2/device';

/** Which file an AuthData came from, so refreshing can write it back without a second argument. */
const authPaths = new WeakMap<AuthData, string>();

export function loadAuth(authPath: string): AuthData | null {
  try {
    const raw = readFileSync(authPath, 'utf8');
    const data = JSON.parse(raw) as Partial<AuthData>;
    if (!data || typeof data.accessToken !== 'string' || typeof data.refreshToken !== 'string') {
      return null;
    }
    const auth: AuthData = {
      clientId: typeof data.clientId === 'string' ? data.clientId : '',
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      scopes: Array.isArray(data.scopes) ? data.scopes.filter((s): s is string => typeof s === 'string') : [],
      obtainedAt: typeof data.obtainedAt === 'number' ? data.obtainedAt : 0,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : 0,
      userId: typeof data.userId === 'string' ? data.userId : undefined,
      login: typeof data.login === 'string' ? data.login : undefined,
    };
    authPaths.set(auth, authPath);
    return auth;
  } catch {
    return null;
  }
}

export function saveAuth(authPath: string, data: AuthData): void {
  const dir = path.dirname(authPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(authPath)}.${process.pid}.${Date.now()}.tmp`);
  const payload: AuthData = {
    clientId: data.clientId,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    scopes: data.scopes,
    obtainedAt: data.obtainedAt,
    expiresAt: data.expiresAt,
    ...(data.userId ? { userId: data.userId } : {}),
    ...(data.login ? { login: data.login } : {}),
  };
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // chmod may fail on unusual filesystems; the file was still created with 0600.
  }
  renameSync(tmpPath, authPath);
  try {
    chmodSync(authPath, 0o600);
  } catch {
    // ignore
  }
}

function expiryFrom(expiresIn: number): number {
  return Date.now() + Math.max(0, expiresIn) * 1000;
}

function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((s): s is string => typeof s === 'string');
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean);
  return [];
}

export async function validateAccessToken(accessToken: string): Promise<ValidateResult | null> {
  try {
    const res = await fetch(VALIDATE_URL, {
      headers: { Authorization: `OAuth ${accessToken}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, unknown>;
    return {
      clientId: String(body.client_id ?? ''),
      login: String(body.login ?? ''),
      userId: String(body.user_id ?? ''),
      scopes: parseScopes(body.scopes),
      expiresIn: Number(body.expires_in ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

export async function refreshAccessToken(
  auth: AuthData,
  clientSecret?: string,
  authPath?: string,
): Promise<AuthData> {
  const clientId = auth.clientId;
  if (!clientId) throw new Error('Twitch client ID is required to refresh the token');
  if (!auth.refreshToken) throw new Error('No Twitch refresh token available');

  const params = new URLSearchParams();
  params.set('grant_type', 'refresh_token');
  params.set('refresh_token', auth.refreshToken);
  params.set('client_id', clientId);
  if (clientSecret) params.set('client_secret', clientSecret);

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    const message = typeof body.message === 'string' ? body.message : `HTTP ${res.status}`;
    throw new Error(`Twitch token refresh failed: ${message}`);
  }

  const now = Date.now();
  const refreshed: AuthData = {
    ...auth,
    clientId,
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : auth.refreshToken,
    scopes: body.scope !== undefined ? parseScopes(body.scope) : auth.scopes,
    obtainedAt: now,
    expiresAt: expiryFrom(Number(body.expires_in ?? 0) || 0),
  };

  const targetPath = authPath ?? authPaths.get(auth);
  if (targetPath) {
    saveAuth(targetPath, refreshed);
    authPaths.set(refreshed, targetPath);
  }
  return refreshed;
}

export async function getValidAccessToken(
  authPath: string,
  clientId: string,
  clientSecret?: string,
): Promise<AuthData> {
  let auth = loadAuth(authPath);
  if (!auth) {
    throw new Error(`No Twitch auth found at ${authPath}. Run "npm run auth" first.`);
  }
  if (clientId && auth.clientId !== clientId) {
    auth = { ...auth, clientId };
    authPaths.set(auth, authPath);
  }

  const valid = await validateAccessToken(auth.accessToken);
  if (valid) {
    if (
      valid.login !== auth.login ||
      valid.userId !== auth.userId ||
      valid.clientId !== auth.clientId
    ) {
      auth = {
        ...auth,
        login: valid.login || auth.login,
        userId: valid.userId || auth.userId,
        clientId: valid.clientId || auth.clientId,
      };
    }
    saveAuth(authPath, auth);
    authPaths.set(auth, authPath);
    return auth;
  }

  const refreshed = await refreshAccessToken(auth, clientSecret);
  saveAuth(authPath, refreshed);
  authPaths.set(refreshed, authPath);
  return refreshed;
}

export async function requestDeviceCode(
  clientId: string,
  scopes: string[] = ['chat:read', 'chat:edit'],
): Promise<DeviceCodeResponse> {
  const params = new URLSearchParams();
  params.set('client_id', clientId);
  params.set('scopes', scopes.join(' '));
  const res = await fetch(DEVICE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.device_code !== 'string' || typeof body.user_code !== 'string') {
    const message = typeof body.message === 'string' ? body.message : `HTTP ${res.status}`;
    throw new Error(`Twitch device code request failed: ${message}`);
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: String(body.verification_uri ?? 'https://www.twitch.tv/activate'),
    expiresIn: Number(body.expires_in ?? 1800) || 1800,
    interval: Number(body.interval ?? 5) || 5,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pollDeviceToken(
  clientId: string,
  deviceCode: string,
  intervalMs: number,
  expiresInMs: number,
  clientSecret?: string,
): Promise<DeviceTokenResult> {
  const deadline = Date.now() + Math.max(0, expiresInMs);
  let interval = Math.max(1000, intervalMs);

  for (;;) {
    const params = new URLSearchParams();
    params.set('client_id', clientId);
    params.set('device_code', deviceCode);
    params.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
    if (clientSecret) params.set('client_secret', clientSecret);

    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.ok && typeof body.access_token === 'string') {
      return {
        accessToken: body.access_token,
        refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : '',
        scopes: parseScopes(body.scope),
        expiresIn: Number(body.expires_in ?? 0) || 0,
      };
    }

    const message = String(body.message ?? body.status ?? '');
    if (message === 'authorization_pending') {
      // keep polling
    } else if (message === 'slow_down') {
      interval += 5000;
    } else if (message === 'expired_token') {
      throw new Error('Device code expired. Run "npm run auth" again.');
    } else if (message === 'access_denied') {
      throw new Error('Authorization was denied in Twitch.');
    } else {
      throw new Error(`Twitch token polling failed: ${message || `HTTP ${res.status}`}`);
    }

    if (Date.now() + interval > deadline) {
      throw new Error('Device code expired before authorization completed. Run "npm run auth" again.');
    }
    await sleep(interval);
  }
}
