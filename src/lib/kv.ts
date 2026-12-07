import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfig } from "./booking/config";

// Server-only key-value store on Supabase (table edustyle.kv, see
// db/migrations/001_edustyle_kv.sql). Replaces Upstash Redis. Uses the
// service_role key, which bypasses RLS: never import this from client code.

export interface Kv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
  /** True the first time `key` is claimed within `ttlSeconds`, false after that. */
  claimOnce(key: string, ttlSeconds: number): Promise<boolean>;
}

// The small part of the Supabase client this module calls. Tests pass a fake.
export type KvClient = Pick<SupabaseClient<any, any, any>, "from" | "rpc">;

const TABLE = "kv";

export function createKv(db: KvClient, now: () => Date = () => new Date()): Kv {
  return {
    async get(key) {
      const { data, error } = await db
        .from(TABLE)
        .select("value, expires_at")
        .eq("key", key)
        .maybeSingle();
      if (error) throw new Error(`kv get failed: ${error.message}`);
      if (!data) return null;
      const row = data as { value: string; expires_at: string | null };
      if (row.expires_at && new Date(row.expires_at).getTime() <= now().getTime()) return null;
      return row.value;
    },

    async set(key, value) {
      const { error } = await db
        .from(TABLE)
        .upsert({ key, value, expires_at: null, updated_at: now().toISOString() }, { onConflict: "key" });
      if (error) throw new Error(`kv set failed: ${error.message}`);
    },

    async del(key) {
      const { error } = await db.from(TABLE).delete().eq("key", key);
      if (error) throw new Error(`kv del failed: ${error.message}`);
    },

    // Done in one SQL statement (edustyle.claim_once): insert, or take over the
    // row only if it has expired. A read-then-write from here would let two
    // concurrent webhook calls both win.
    async claimOnce(key, ttlSeconds) {
      const { data, error } = await db.rpc("claim_once", {
        p_key: key,
        p_ttl_seconds: Math.max(1, Math.floor(ttlSeconds)),
      });
      if (error) throw new Error(`kv claimOnce failed: ${error.message}`);
      return data === true;
    },
  };
}

let cached: Kv | null = null;

/** The shared store, or null when SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set. */
export function getKv(): Kv | null {
  const cfg = supabaseConfig();
  if (!cfg) return null;
  if (!cached) {
    const client = createClient(cfg.url, cfg.serviceRoleKey, {
      db: { schema: "edustyle" },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    cached = createKv(client);
  }
  return cached;
}
