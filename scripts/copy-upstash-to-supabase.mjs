// One-off copy of Edu Style's data from Upstash Redis to Supabase (edustyle.kv).
//
//   node scripts/copy-upstash-to-supabase.mjs            # dry run (default): lists what would be copied
//   node scripts/copy-upstash-to-supabase.mjs --apply    # writes to Supabase (upsert, overwrites same keys)
//
// Reads:  KV_REST_API_URL, KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN)
// Writes: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (only with --apply)
//
// Copies every "edustyle:*" string key except "edustyle:once:*" (short-lived
// idempotency keys). Prints key names and value lengths only, never values:
// one of them is the owner's Google refresh token.

import { createClient } from "@supabase/supabase-js";

const apply = process.argv.includes("--apply");

const upstashUrl = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL ?? "";
const upstashToken = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? "";
if (!upstashUrl || !upstashToken) {
  console.error("Missing KV_REST_API_URL / KV_REST_API_TOKEN.");
  process.exit(1);
}

async function redis(...command) {
  const res = await fetch(upstashUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${upstashToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    throw new Error(`Upstash ${command[0]} failed (HTTP ${res.status}): ${body.error ?? "no body"}`);
  }
  return body.result;
}

async function scanKeys(pattern) {
  const keys = new Set();
  let cursor = "0";
  do {
    const [next, batch] = await redis("SCAN", cursor, "MATCH", pattern, "COUNT", "200");
    for (const k of batch) keys.add(k);
    cursor = String(next);
  } while (cursor !== "0");
  return [...keys].sort();
}

const rows = [];
const skipped = [];
let onceKeys = 0;
for (const key of await scanKeys("edustyle:*")) {
  if (key.startsWith("edustyle:once:")) {
    onceKeys++; // not listed: these key names contain client phone numbers
    continue;
  }
  const type = await redis("TYPE", key);
  if (type !== "string") {
    skipped.push(`${key}  (type ${type}, not copied)`);
    continue;
  }
  const value = await redis("GET", key);
  if (value === null) continue; // expired between SCAN and GET
  const pttl = Number(await redis("PTTL", key));
  const expires_at = pttl > 0 ? new Date(Date.now() + pttl).toISOString() : null;
  rows.push({ key, value: String(value), expires_at, updated_at: new Date().toISOString() });
}

console.log(`${apply ? "COPY" : "DRY RUN"}: ${rows.length} key(s) to copy`);
for (const r of rows) {
  console.log(`  ${r.key}  (${r.value.length} chars${r.expires_at ? `, expires ${r.expires_at}` : ""})`);
}
if (onceKeys) console.log(`Skipped ${onceKeys} edustyle:once:* idempotency key(s).`);
if (skipped.length) {
  console.log(`Skipped ${skipped.length}:`);
  for (const s of skipped) console.log(`  ${s}`);
}

if (!apply) {
  console.log("Nothing written. Re-run with --apply to copy.");
  process.exit(0);
}

const supabaseUrl = process.env.SUPABASE_URL ?? "";
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!supabaseUrl || !serviceRoleKey) {
  console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}
const db = createClient(supabaseUrl, serviceRoleKey, {
  db: { schema: "edustyle" },
  auth: { persistSession: false, autoRefreshToken: false },
});

if (rows.length) {
  const { error } = await db.from("kv").upsert(rows, { onConflict: "key" });
  if (error) {
    console.error(`Supabase upsert failed: ${error.message}`);
    process.exit(1);
  }
}

// Read back and compare lengths, still without printing values.
const { data, error } = await db.from("kv").select("key, value").in("key", rows.map((r) => r.key));
if (error) {
  console.error(`Supabase read-back failed: ${error.message}`);
  process.exit(1);
}
const got = new Map(data.map((d) => [d.key, d.value]));
let bad = 0;
for (const r of rows) {
  const ok = got.get(r.key) === r.value;
  if (!ok) bad++;
  console.log(`  ${ok ? "OK      " : "MISMATCH"} ${r.key}`);
}
console.log(bad ? `${bad} mismatch(es).` : "All keys copied and verified.");
process.exit(bad ? 1 : 0);
