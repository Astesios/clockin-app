import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../workers/sync-proxy.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const ENV = {
  SYNC_KEY: "test-sync-key",
  GITHUB_TOKEN: "test-github-token",
  GITHUB_REPO: "Astesios/clockin-data",
  GITHUB_PATH: "clockin.enc.json",
  GITHUB_BRANCH: "main",
  ALLOWED_ORIGIN: "https://astesios.github.io",
};
const ORIGIN = "https://astesios.github.io";
const AUTH = "Bearer test-sync-key";

const envelope = {
  v: 1,
  kdf: "PBKDF2-SHA256",
  iterations: 210000,
  salt: Buffer.from("0123456789abcdef").toString("base64"),
  iv: Buffer.from("0123456789ab").toString("base64"),
  ciphertext: Buffer.from("encrypted attendance payload").toString("base64"),
};

async function callWorker({ method = "GET", origin = ORIGIN, auth = AUTH, body } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (auth) headers.Authorization = auth;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const request = new Request("https://clockin-sync.example.workers.dev/sync", {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await worker.fetch(request, ENV);
  const text = await response.text();
  return { response, json: text ? JSON.parse(text) : null };
}

function mockGithub(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls);
  };
  return calls;
}

test("answers CORS preflight for the allowed origin without auth", async () => {
  const { response } = await callWorker({
    method: "OPTIONS",
    auth: "",
    body: undefined,
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /PUT/);
  assert.match(response.headers.get("Access-Control-Allow-Headers") || "", /Authorization/);
});

test("rejects a foreign origin and a missing or wrong sync key", async () => {
  let foreign = await callWorker({ origin: "https://evil.example" });
  assert.equal(foreign.response.status, 403);

  let missing = await callWorker({ auth: "" });
  assert.equal(missing.response.status, 401);

  let wrong = await callWorker({ auth: "Bearer wrong" });
  assert.equal(wrong.response.status, 401);
});

test("reads and writes an encrypted envelope through GitHub Contents API", async () => {
  const calls = mockGithub(async (url, init) => {
    if (init.method === "PUT") {
      return new Response(JSON.stringify({ content: { sha: "new-blob-sha" } }), { status: 200 });
    }
    const file = {
      type: "file",
      sha: "current-blob-sha",
      encoding: "base64",
      content: Buffer.from(JSON.stringify(envelope)).toString("base64"),
    };
    return new Response(JSON.stringify(file), { status: 200 });
  });

  const read = await callWorker();
  assert.equal(read.response.status, 200);
  assert.deepEqual(read.json, { sha: "current-blob-sha", envelope });

  const write = await callWorker({
    method: "PUT",
    body: { baseSha: "current-blob-sha", envelope },
  });
  assert.equal(write.response.status, 200);
  assert.deepEqual(write.json, { sha: "new-blob-sha" });
  assert.equal(calls.length, 2);

  const githubRead = calls[0];
  assert.match(githubRead.url, /api\.github\.com\/repos\/Astesios\/clockin-data\/contents\/clockin\.enc\.json/);
  assert.equal(githubRead.init.headers.Authorization, "Bearer test-github-token");

  const githubWrite = calls[1];
  assert.equal(githubWrite.init.method, "PUT");
  const payload = JSON.parse(githubWrite.init.body);
  assert.equal(payload.sha, "current-blob-sha");
  assert.equal(payload.branch, "main");
  assert.deepEqual(JSON.parse(Buffer.from(payload.content, "base64").toString("utf8")), envelope);
});

test("maps an absent data file to an empty remote and a write conflict to 409", async () => {
  mockGithub(async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }));
  const read = await callWorker();
  assert.equal(read.response.status, 200);
  assert.deepEqual(read.json, { sha: null, envelope: null });

  mockGithub(async () => new Response(JSON.stringify({ message: "sha mismatch" }), { status: 422 }));
  const write = await callWorker({ method: "PUT", body: { baseSha: "old-sha", envelope } });
  assert.equal(write.response.status, 409);
  assert.equal(write.json.error, "conflict");
});

test("rejects invalid envelopes and unsupported methods before touching GitHub", async () => {
  const calls = mockGithub(async () => new Response("{}", { status: 500 }));

  const invalid = await callWorker({
    method: "PUT",
    body: { baseSha: null, envelope: { ...envelope, v: 2 } },
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.json.error, "invalid_envelope");

  const post = await callWorker({ method: "POST", body: {} });
  assert.equal(post.response.status, 405);
  assert.equal(calls.length, 0);
});

test("reports a missing GitHub token as not configured", async () => {
  const request = new Request("https://clockin-sync.example.workers.dev/sync", {
    headers: { Origin: ORIGIN, Authorization: AUTH },
  });
  const response = await worker.fetch(request, {
    SYNC_KEY: "test-sync-key",
    ALLOWED_ORIGIN: ORIGIN,
  });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "not_configured");
});
