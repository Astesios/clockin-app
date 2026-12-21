/**
 * clockin-sync — Cloudflare Worker proxy for an encrypted GitHub repository file.
 *
 * The browser talks to this Worker with a Bearer SYNC_KEY. The Worker talks to
 * GitHub with a fine-grained PAT held only in Cloudflare Secrets. Attendance
 * records are already encrypted on the client; this Worker stores ciphertext
 * envelopes and never needs the encryption passphrase.
 *
 * Worker secrets/variables:
 *   SYNC_KEY        required  Bearer token shared with the PWA
 *   GITHUB_TOKEN    required  fine-grained PAT: Contents read/write on the data repo
 *   GITHUB_REPO     optional  default Astesios/clockin-data
 *   GITHUB_PATH     optional  default clockin.enc.json
 *   GITHUB_BRANCH   optional  default main
 *   ALLOWED_ORIGIN  optional  default https://astesios.github.io (comma-separated)
 */

const DEFAULT_REPO = "Astesios/clockin-data";
const DEFAULT_PATH = "clockin.enc.json";
const DEFAULT_BRANCH = "main";
const DEFAULT_ALLOWED_ORIGIN = "https://astesios.github.io";
const MAX_REQUEST_BYTES = 512 * 1024;
const MAX_CIPHERTEXT_CHARS = 460 * 1024;
const GITHUB_TIMEOUT_MS = 15000;

class SyncError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export default {
  async fetch(request, env = {}) {
    const origin = request.headers.get("Origin") || "";
    const responseHeaders = corsHeaders(origin, env);

    try {
      checkOrigin(origin, env);

      const endpoint = new URL(request.url);
      if (endpoint.pathname.replace(/\/+$/, "") !== "/sync") {
        throw new SyncError(404, "not_found", "Not found.");
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: responseHeaders });
      }
      if (request.method !== "GET" && request.method !== "PUT") {
        throw new SyncError(405, "method_not_allowed", "Method not allowed.");
      }

      authorize(request, env);
      requireGitHubConfig(env);

      if (request.method === "GET") {
        const remote = await readRemote(env);
        return jsonResponse(remote, 200, responseHeaders);
      }

      const body = await readJsonBody(request);
      const baseSha =
        typeof body.baseSha === "string" && body.baseSha.length > 0 ? body.baseSha : null;
      const envelope = validateEnvelope(body.envelope);
      const result = await writeRemote(env, baseSha, envelope);
      return jsonResponse(result, 200, responseHeaders);
    } catch (error) {
      const known = error instanceof SyncError;
      if (!known) console.error("clockin-sync worker error", error);
      return jsonResponse(
        {
          error: known ? error.code : "internal",
          message: known ? error.message : "Internal error.",
        },
        known ? error.status : 500,
        responseHeaders,
      );
    }
  },
};

function jsonResponse(payload, status, headers) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function checkOrigin(origin, env) {
  if (origin && !allowedOrigins(env).includes(origin)) {
    throw new SyncError(403, "origin_not_allowed", "Origin not allowed.");
  }
}

function corsHeaders(origin, env) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  };
  if (origin && allowedOrigins(env).includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function authorize(request, env) {
  if (!env.SYNC_KEY) {
    throw new SyncError(500, "not_configured", "SYNC_KEY is not configured.");
  }
  const expected = `Bearer ${env.SYNC_KEY}`;
  if (!safeEqual(request.headers.get("Authorization") || "", expected)) {
    throw new SyncError(401, "unauthorized", "Unauthorized.");
  }
}

function requireGitHubConfig(env) {
  if (!env.GITHUB_TOKEN) {
    throw new SyncError(500, "not_configured", "GITHUB_TOKEN is not configured.");
  }
}

function githubRepo(env) {
  return env.GITHUB_REPO || DEFAULT_REPO;
}

function githubPath(env) {
  return env.GITHUB_PATH || DEFAULT_PATH;
}

function githubBranch(env) {
  return env.GITHUB_BRANCH || DEFAULT_BRANCH;
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "clockin-sync-worker",
  };
}

function contentsUrl(env, withRef = false) {
  const repo = githubRepo(env);
  const path = githubPath(env)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = new URL(`https://api.github.com/repos/${repo}/contents/${path}`);
  if (withRef) url.searchParams.set("ref", githubBranch(env));
  return url;
}

async function githubFetch(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new SyncError(504, "github_timeout", "GitHub timed out.");
    }
    throw new SyncError(502, "github_unreachable", "GitHub request failed.");
  } finally {
    clearTimeout(timer);
  }
}

async function readRemote(env) {
  const response = await githubFetch(contentsUrl(env, true), {
    headers: githubHeaders(env),
  });

  if (response.status === 404) {
    return { sha: null, envelope: null };
  }
  if (!response.ok) {
    throw new SyncError(502, "github_read_failed", "Could not read the sync file.");
  }

  let file;
  try {
    file = await response.json();
  } catch {
    throw new SyncError(502, "github_read_failed", "GitHub returned an invalid response.");
  }

  if (!file || file.type !== "file" || typeof file.sha !== "string" || typeof file.content !== "string") {
    throw new SyncError(502, "github_read_failed", "GitHub returned an invalid file.");
  }

  let envelope;
  try {
    envelope = validateEnvelope(JSON.parse(decodeBase64Text(file.content)));
  } catch (error) {
    if (error instanceof SyncError) throw error;
    throw new SyncError(502, "invalid_remote_data", "The remote sync file is not valid.");
  }

  return { sha: file.sha, envelope };
}

async function writeRemote(env, baseSha, envelope) {
  const content = JSON.stringify(envelope);
  const payload = {
    message: `clockin sync ${new Date().toISOString()}`,
    content: encodeBase64Text(content),
    branch: githubBranch(env),
  };
  if (baseSha) payload.sha = baseSha;

  const response = await githubFetch(contentsUrl(env), {
    method: "PUT",
    headers: {
      ...githubHeaders(env),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (response.status === 409 || response.status === 422) {
    throw new SyncError(409, "conflict", "The remote sync file changed.");
  }
  if (!response.ok) {
    throw new SyncError(502, "github_write_failed", "Could not write the sync file.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new SyncError(502, "github_write_failed", "GitHub returned an invalid response.");
  }
  const sha = result?.content?.sha;
  if (typeof sha !== "string" || !sha) {
    throw new SyncError(502, "github_write_failed", "GitHub did not return a file SHA.");
  }
  return { sha };
}

function validateEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SyncError(400, "invalid_envelope", "envelope must be an object.");
  }
  if (value.v !== 1) throw new SyncError(400, "invalid_envelope", "Unsupported envelope version.");
  if (value.kdf !== "PBKDF2-SHA256") {
    throw new SyncError(400, "invalid_envelope", "Unsupported KDF.");
  }
  if (!Number.isInteger(value.iterations) || value.iterations < 10000 || value.iterations > 1000000) {
    throw new SyncError(400, "invalid_envelope", "Invalid KDF iterations.");
  }
  for (const field of ["salt", "iv", "ciphertext"]) {
    if (typeof value[field] !== "string" || !base64Pattern.test(value[field])) {
      throw new SyncError(400, "invalid_envelope", `Invalid ${field}.`);
    }
  }
  if (value.salt.length > 160 || value.iv.length > 80) {
    throw new SyncError(400, "invalid_envelope", "Invalid encryption metadata.");
  }
  if (value.ciphertext.length === 0 || value.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
    throw new SyncError(400, "invalid_envelope", "Invalid ciphertext.");
  }
  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations: value.iterations,
    salt: value.salt,
    iv: value.iv,
    ciphertext: value.ciphertext,
  };
}

const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/;

async function readJsonBody(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    throw new SyncError(413, "payload_too_large", "Request body too large.");
  }
  let buffer;
  try {
    buffer = await request.arrayBuffer();
  } catch {
    throw new SyncError(400, "invalid_body", "Could not read the request body.");
  }
  if (buffer.byteLength > MAX_REQUEST_BYTES) {
    throw new SyncError(413, "payload_too_large", "Request body too large.");
  }
  try {
    const value = JSON.parse(new TextDecoder().decode(buffer));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("not an object");
    }
    return value;
  } catch {
    throw new SyncError(400, "invalid_body", "Request body must be valid JSON.");
  }
}

function encodeBase64Text(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64Text(value) {
  const binary = atob(value.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder().decode(bytes);
}

function safeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}
