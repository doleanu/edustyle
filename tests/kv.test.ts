import { test } from "node:test";
import assert from "node:assert/strict";
import { createKv } from "../src/lib/kv";
import { kvStorage } from "../src/lib/pricelist/storage.supabase";
import { fakeSupabase } from "./fakeSupabase";

function setup() {
  const clock = { now: Date.parse("2027-01-10T10:00:00Z") };
  const fake = fakeSupabase(clock);
  const kv = createKv(fake.client, () => new Date(clock.now));
  return { clock, fake, kv };
}

test("get returns null for a missing key", async () => {
  const { kv } = setup();
  assert.equal(await kv.get("edustyle:owner:settings"), null);
});

test("set then get round-trips the string value, set overwrites", async () => {
  const { kv, fake } = setup();
  await kv.set("edustyle:owner:settings", '{"slot":30}');
  assert.equal(await kv.get("edustyle:owner:settings"), '{"slot":30}');
  await kv.set("edustyle:owner:settings", '{"slot":45}');
  assert.equal(await kv.get("edustyle:owner:settings"), '{"slot":45}');
  assert.equal(fake.rows.get("edustyle:owner:settings")?.expires_at, null);
  assert.ok(fake.calls.includes("upsert:edustyle:owner:settings:key"));
});

test("del removes the key", async () => {
  const { kv } = setup();
  await kv.set("edustyle:owner:refresh_token", "tok");
  await kv.del("edustyle:owner:refresh_token");
  assert.equal(await kv.get("edustyle:owner:refresh_token"), null);
});

test("get ignores a row whose expires_at has passed", async () => {
  const { kv, fake, clock } = setup();
  fake.rows.set("k", {
    key: "k",
    value: "v",
    expires_at: new Date(clock.now - 1000).toISOString(),
    updated_at: new Date(clock.now).toISOString(),
  });
  assert.equal(await kv.get("k"), null);
});

test("errors from Supabase are thrown, not swallowed", async () => {
  const { kv, fake } = setup();
  fake.failNextWith("boom");
  await assert.rejects(kv.get("k"), /kv get failed: boom/);
  fake.failNextWith("boom");
  await assert.rejects(kv.set("k", "v"), /kv set failed: boom/);
  fake.failNextWith("boom");
  await assert.rejects(kv.del("k"), /kv del failed: boom/);
  fake.failNextWith("boom");
  await assert.rejects(kv.claimOnce("k", 60), /kv claimOnce failed: boom/);
});

test("claimOnce: first claim wins, repeats within the TTL lose", async () => {
  const { kv, clock } = setup();
  assert.equal(await kv.claimOnce("edustyle:once:wa-fallback:SM1", 86400), true);
  assert.equal(await kv.claimOnce("edustyle:once:wa-fallback:SM1", 86400), false);
  clock.now += 86399 * 1000;
  assert.equal(await kv.claimOnce("edustyle:once:wa-fallback:SM1", 86400), false);
});

test("claimOnce: can be claimed again once the TTL has passed", async () => {
  const { kv, clock } = setup();
  assert.equal(await kv.claimOnce("edustyle:once:wa-inbound:+34600", 60), true);
  clock.now += 60 * 1000;
  assert.equal(await kv.claimOnce("edustyle:once:wa-inbound:+34600", 60), true);
  assert.equal(await kv.claimOnce("edustyle:once:wa-inbound:+34600", 60), false);
});

test("claimOnce: keys are independent", async () => {
  const { kv } = setup();
  assert.equal(await kv.claimOnce("a", 60), true);
  assert.equal(await kv.claimOnce("b", 60), true);
});

test("claimOnce sends one atomic rpc with a whole, positive TTL", async () => {
  const { kv, fake } = setup();
  await kv.claimOnce("x", 0.4);
  await kv.claimOnce("y", 90.9);
  assert.deepEqual(
    fake.calls.filter((c) => c.startsWith("rpc:")),
    ["rpc:claim_once:x:1", "rpc:claim_once:y:90"]
  );
});

test("claimOnce treats a non-true rpc result as not claimed", async () => {
  const kv = createKv({
    from: () => {
      throw new Error("unused");
    },
    rpc: async () => ({ data: null, error: null }),
  } as any);
  assert.equal(await kv.claimOnce("k", 60), false);
});

test("pricelist storage maps names to prefixed keys", async () => {
  const { kv, fake } = setup();
  const storage = kvStorage(kv, "edustyle:owner:pricelist");
  assert.equal(await storage.read("pricelist.json"), null);
  await storage.write("pricelist.json", '{"version":1}');
  assert.equal(await storage.read("pricelist.json"), '{"version":1}');
  assert.ok(fake.rows.has("edustyle:owner:pricelist:pricelist.json"));
});
