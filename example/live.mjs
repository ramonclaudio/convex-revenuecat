// Runs the built package on a local Convex backend, against a fake RevenueCat.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ConvexClient } from "convex/browser";
import { anyApi } from "convex/server";

const DIR = ".live";
const FAKE = "http://127.0.0.1:4010";
const options = {
  cwd: DIR,
  env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" },
};
const convex = ["../node_modules/convex/bin/main.js"];
const { isPremium, refresh, accessChanges } = anyApi.revenuecat;

let expiresAt = 0;
let reads = 0;
let backend;
let client;
let site;

const revenuecat = createServer((request, response) => {
  const path = request.url.split("?")[0];
  const page = (items) => ({ items, next_page: null });
  const active = { entitlement_id: "entl1", expires_at: expiresAt };
  let body = page([]);
  if (path.endsWith("/entitlements/entl1")) body = { lookup_key: "premium" };
  if (path.endsWith("/demo-user/active_entitlements")) {
    reads++;
    body = page(expiresAt > Date.now() ? [active] : []);
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
});

const post = async (authorization = "password") => {
  const event = { id: crypto.randomUUID(), type: "TEST_EVENT" };
  const response = await fetch(`${site}/webhooks/revenuecat`, {
    method: "POST",
    headers: { authorization },
    body: JSON.stringify({ event: { ...event, app_user_id: "demo-user" } }),
  });
  return response.status;
};

/** Resolves with the time when the live query first shows `value`. */
const premiumIs = (value) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(reject, 15_000, new Error(`never ${value}`));
    const stop = client.onUpdate(isPremium, {}, (now) => {
      if (now !== value) return;
      clearTimeout(timer);
      resolve(Date.now());
      setTimeout(() => stop());
    });
  });

async function start() {
  rmSync(DIR, { recursive: true, force: true });
  for (const path of ["dist", "package.json", "convex.json", "example/convex"])
    cpSync(path, `${DIR}/${path}`, { recursive: true });
  const file = `${DIR}/dist/component/revenuecat.js`;
  const code = readFileSync(file, "utf8");
  assert.match(code, /https:\/\/api\.revenuecat\.com/);
  writeFileSync(file, code.replace("https://api.revenuecat.com", FAKE));

  revenuecat.listen(4010);
  execFileSync("node", [...convex, "init"], options);
  for (const [name, value] of [
    ["REVENUECAT_API_KEY", "sk_test"],
    ["REVENUECAT_PROJECT_ID", "proj1"],
    ["REVENUECAT_WEBHOOK_AUTH", "password"],
  ])
    execFileSync("node", [...convex, "env", "set", name, value], options);
  backend = spawn(
    "node",
    [...convex, "dev", "--typecheck-components"],
    options,
  );
  let log = "";
  for (const stream of [backend.stdout, backend.stderr])
    stream.on("data", (data) => (log += data));
  for (let i = 0; !log.includes("functions ready"); i++) {
    assert.ok(i < 600 && backend.exitCode === null, log);
    await sleep(100);
  }
  const url = (name) =>
    new RegExp(`${name}=(\\S+)`).exec(readFileSync(`${DIR}/.env.local`))[1];
  site = url("CONVEX_SITE_URL");
  client = new ConvexClient(url("CONVEX_URL"));
}

async function stop() {
  await client?.close();
  backend?.kill("SIGINT");
  revenuecat.close();
  rmSync(DIR, { recursive: true, force: true });
}

await test("the example app on a real backend", async (t) => {
  t.after(stop);
  await start();

  await t.test("a webhook needs the password", async () => {
    assert.equal(await post("wrong"), 401);
  });

  await t.test(
    "refresh works without a webhook, and access ends by itself",
    async () => {
      expiresAt = Date.now() + 4_000;
      await client.mutation(refresh, {});
      await premiumIs(true);
      const late = (await premiumIs(false)) - expiresAt;
      assert.ok(late > 0 && late < 3_000, `ended ${late} ms after expiry`);
    },
  );

  await t.test(
    "a burst of webhooks turns access on and shares reads",
    async () => {
      const startedAt = Date.now();
      reads = 0;
      expiresAt = startedAt + 3_600_000;
      const statuses = await Promise.all(
        Array.from({ length: 10 }, () => post()),
      );
      assert.deepEqual(new Set(statuses), new Set([200]));
      await premiumIs(true);
      await sleep(500);
      const ms = Date.now() - startedAt;
      assert.ok(reads <= 2 + ms / 250, `${reads} reads in ${ms} ms`);
    },
  );

  await t.test("a refund turns access off", async () => {
    expiresAt = 0;
    await post();
    await premiumIs(false);
  });

  await t.test("the app's hook saw every change", async () => {
    const changes = await client.query(accessChanges, {});
    assert.deepEqual(
      changes.map((change) => change.active),
      [false, true, false, true],
    );
  });
});
