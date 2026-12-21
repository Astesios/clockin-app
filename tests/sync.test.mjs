import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SYNC_ITERATIONS,
  SyncRequestError,
  canonicalDataString,
  clearSyncConfig,
  dataEquals,
  decryptSyncData,
  encryptSyncData,
  fetchRemoteSync,
  loadSyncConfig,
  normalizeWorkerBase,
  planSync,
  pushRemoteSync,
  saveSyncConfig,
} from "../src/sync.js";

const originalFetch = globalThis.fetch;
const originalLocalStorage = globalThis.localStorage;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
});

const data = {
  version: 1,
  startedAt: "2026-12-01",
  records: {
    "2026-12-01": { date: "2026-12-01", leave: false, checkIn: "08:30", checkOut: "18:00" },
    "2026-12-02": { date: "2026-12-02", leave: true, checkIn: null, checkOut: null },
  },
};

test("encrypts and decrypts the complete attendance payload client-side", async () => {
  const envelope = await encryptSyncData(data, "correct horse battery", { iterations: 10000 });
  assert.equal(envelope.v, 1);
  assert.equal(envelope.kdf, "PBKDF2-SHA256");
  assert.equal(envelope.iterations, 10000);
  assert.ok(envelope.salt && envelope.iv && envelope.ciphertext);
  assert.equal(JSON.stringify(envelope).includes("checkIn"), false);
  assert.equal(JSON.stringify(envelope).includes("08:30"), false);

  const decrypted = await decryptSyncData(envelope, "correct horse battery");
  assert.deepEqual(decrypted, data);
});

test("uses the default PBKDF2 iteration count and rejects wrong or tampered data", async () => {
  const envelope = await encryptSyncData(data, "another long passphrase");
  assert.equal(envelope.iterations, DEFAULT_SYNC_ITERATIONS);

  await assert.rejects(
    () => decryptSyncData(envelope, "wrong passphrase"),
    /加密口令不正确/,
  );
  const tampered = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -4) + "AAAA" };
  await assert.rejects(() => decryptSyncData(tampered, "another long passphrase"));
});

test("compares data canonically regardless of record key order", () => {
  const reversed = {
    ...data,
    records: Object.fromEntries(Object.entries(data.records).reverse()),
  };
  assert.equal(canonicalDataString(data), canonicalDataString(reversed));
  assert.equal(dataEquals(data, reversed), true);
  assert.equal(dataEquals(data, { ...data, startedAt: "2026-11-30" }), false);
  assert.equal(dataEquals(data, { ...data, records: { ...data.records, "2026-12-03": data.records["2026-12-01"] } }), false);
});

test("persists and clears the local sync configuration", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const config = {
    workerUrl: "https://clockin-sync.example.workers.dev",
    syncKey: "sync-key",
    passphrase: "encryption passphrase",
    lastSha: "abc",
    lastSyncedAt: "2026-12-21T03:00:00.000Z",
    dirty: true,
  };
  saveSyncConfig(config);
  assert.deepEqual(loadSyncConfig(), { version: 1, ...config });
  clearSyncConfig();
  assert.equal(loadSyncConfig(), null);
});

test("normalizes Worker URLs and rejects insecure non-local addresses", () => {
  assert.equal(
    normalizeWorkerBase("https://clockin-sync.example.workers.dev/"),
    "https://clockin-sync.example.workers.dev",
  );
  assert.equal(
    normalizeWorkerBase("https://clockin-sync.example.workers.dev/sync"),
    "https://clockin-sync.example.workers.dev",
  );
  assert.equal(normalizeWorkerBase("http://127.0.0.1:8788"), "http://127.0.0.1:8788");
  assert.throws(() => normalizeWorkerBase("http://example.com"), /HTTPS/);
  assert.throws(() => normalizeWorkerBase("not a url"), /格式不正确/);
});

test("sends authenticated GET and PUT requests to the Worker", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const body = init.method === "PUT"
      ? { sha: "new-sha" }
      : { sha: "old-sha", envelope: { v: 1, kdf: "PBKDF2-SHA256", iterations: 10000, salt: "c2FsdA==", iv: "aXY=", ciphertext: "YWJj" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const config = { workerUrl: "https://clockin-sync.example.workers.dev", syncKey: "sync-key" };

  const remote = await fetchRemoteSync(config);
  assert.equal(remote.sha, "old-sha");
  assert.equal(calls[0].url, "https://clockin-sync.example.workers.dev/sync");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sync-key");

  const pushed = await pushRemoteSync(config, "old-sha", remote.envelope);
  assert.equal(pushed.sha, "new-sha");
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    baseSha: "old-sha",
    envelope: remote.envelope,
  });
});

test("maps Worker errors to SyncRequestError", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "unauthorized", message: "Unauthorized." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  await assert.rejects(
    () => fetchRemoteSync({ workerUrl: "https://clockin-sync.example.workers.dev", syncKey: "bad" }),
    (error) => error instanceof SyncRequestError && error.status === 401 && error.code === "unauthorized",
  );
});

test("plans push, adopt, mark-synced and conflict decisions", () => {
  const base = { local: data, lastSha: "sha-1", dirty: false };
  assert.deepEqual(planSync({ ...base, remote: data, remoteSha: "sha-1" }), {
    action: "mark-synced",
    sha: "sha-1",
  });
  assert.deepEqual(
    planSync({ ...base, dirty: true, remote: { ...data, startedAt: "2026-11-30" }, remoteSha: "sha-1" }),
    { action: "push", baseSha: "sha-1" },
  );
  assert.deepEqual(
    planSync({ ...base, dirty: true, remote: { ...data, startedAt: "2026-11-30" }, remoteSha: "sha-2" }),
    { action: "conflict" },
  );
  assert.deepEqual(
    planSync({ ...base, remote: { ...data, startedAt: "2026-11-30" }, remoteSha: "sha-2" }),
    { action: "adopt" },
  );
  assert.deepEqual(planSync({ ...base, remote: null, remoteSha: null, dirty: false }), {
    action: "push",
    baseSha: null,
  });
  assert.deepEqual(
    planSync({ ...base, local: { version: 1, startedAt: "2026-12-01", records: {} }, remote: null, remoteSha: null, dirty: true }),
    { action: "mark-synced", sha: null },
  );
});
