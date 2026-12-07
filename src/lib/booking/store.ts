import { getKv } from "../kv";
import { normalizeSettings, type Settings } from "./settings";

// Single-tenant persistence (Supabase, table edustyle.kv). Two keys:
//   owner:refresh_token  -> the barber's Google refresh token, obtained once at
//                           OAuth and reused server-side to read/write his
//                           calendar even when he isn't the one browsing.
//   owner:settings       -> weekly hours + slot length (JSON).

// Same key names as in the former Upstash database, so the copied rows match.
const TOKEN_KEY = "edustyle:owner:refresh_token";
const SETTINGS_KEY = "edustyle:owner:settings";

export async function saveRefreshToken(token: string) {
  const kv = getKv();
  if (!kv) throw new Error("KV not configured");
  await kv.set(TOKEN_KEY, token);
}

export async function getRefreshToken(): Promise<string | null> {
  const kv = getKv();
  if (!kv) return null;
  return kv.get(TOKEN_KEY);
}

export async function clearRefreshToken() {
  const kv = getKv();
  if (!kv) return;
  await kv.del(TOKEN_KEY);
}

export async function saveSettings(s: Settings) {
  const kv = getKv();
  if (!kv) throw new Error("KV not configured");
  await kv.set(SETTINGS_KEY, JSON.stringify(s));
}

export async function getSettings(): Promise<Settings | null> {
  const kv = getKv();
  if (!kv) return null;
  // normalizeSettings migrates the pre-split-shift single-range shape to the
  // current multi-range shape transparently.
  const raw = await kv.get(SETTINGS_KEY);
  if (!raw) return null;
  return normalizeSettings(JSON.parse(raw));
}

// True the first time `key` is claimed within `ttlSeconds`, false after that.
// Used to make webhook handlers idempotent (Twilio may repeat a callback) and
// to cap anything a stranger could otherwise trigger repeatedly.
export async function claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
  const kv = getKv();
  if (!kv) return false;
  return kv.claimOnce(`edustyle:once:${key}`, ttlSeconds);
}
