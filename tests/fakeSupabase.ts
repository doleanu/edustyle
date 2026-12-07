// In-memory stand-in for the parts of the Supabase client src/lib/kv.ts calls.
// claim_once mirrors the SQL function in db/migrations/001_edustyle_kv.sql.

type Row = { key: string; value: string; expires_at: string | null; updated_at: string };

export function fakeSupabase(clock: { now: number }) {
  const rows = new Map<string, Row>();
  const calls: string[] = [];
  let failNext: string | null = null;

  const result = <T>(data: T) => {
    if (failNext) {
      const message = failNext;
      failNext = null;
      return { data: null, error: { message } };
    }
    return { data, error: null };
  };

  const client = {
    from(table: string) {
      if (table !== "kv") throw new Error(`unexpected table ${table}`);
      return {
        select(_cols: string) {
          return {
            eq(_col: "key", key: string) {
              return {
                async maybeSingle() {
                  calls.push(`select:${key}`);
                  const r = rows.get(key);
                  return result(r ? { value: r.value, expires_at: r.expires_at } : null);
                },
              };
            },
          };
        },
        async upsert(row: Row, opts: { onConflict: string }) {
          calls.push(`upsert:${row.key}:${opts.onConflict}`);
          const res = result(null);
          if (!res.error) rows.set(row.key, { ...row });
          return res;
        },
        delete() {
          return {
            async eq(_col: "key", key: string) {
              calls.push(`delete:${key}`);
              const res = result(null);
              if (!res.error) rows.delete(key);
              return res;
            },
          };
        },
      };
    },
    async rpc(fn: string, args: { p_key: string; p_ttl_seconds: number }) {
      calls.push(`rpc:${fn}:${args.p_key}:${args.p_ttl_seconds}`);
      if (fn !== "claim_once") throw new Error(`unexpected rpc ${fn}`);
      if (failNext) return result(null);
      const existing = rows.get(args.p_key);
      const expired =
        existing?.expires_at != null && new Date(existing.expires_at).getTime() <= clock.now;
      if (existing && !expired) return result(false);
      rows.set(args.p_key, {
        key: args.p_key,
        value: "1",
        expires_at: new Date(clock.now + args.p_ttl_seconds * 1000).toISOString(),
        updated_at: new Date(clock.now).toISOString(),
      });
      return result(true);
    },
  };

  return {
    client: client as any,
    rows,
    calls,
    failNextWith(message: string) {
      failNext = message;
    },
  };
}
