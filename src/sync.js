// Client-side encrypted sync helpers for clockin-app.
//
// The browser encrypts the complete attendance JSON with a user passphrase
// before it leaves the device. The Worker and the private GitHub repository
// only ever see the envelope below; the passphrase and plaintext never go up.

import { normalizeData } from "./core.js";

export const SYNC_CONFIG_KEY = "clockin.sync.v1";
export const DEFAULT_SYNC_ITERATIONS = 210000;

const SYNC_FORMAT = "clockin-sync";
const SYNC_FORMAT_VERSION = 1;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_CACHE = new Map();

export class SyncRequestError extends Error {
  constructor(status, code, message) {
    super(message || code || "Sync request failed");
    this.status = status;
    this.code = code;
  }
}

export function loadSyncConfig() {
  let raw = null;
  try {
    raw = localStorage.getItem(SYNC_CONFIG_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.workerUrl !== "string" || !parsed.workerUrl.trim()) return null;
    if (typeof parsed.syncKey !== "string" || !parsed.syncKey) return null;
    if (typeof parsed.passphrase !== "string" || !parsed.passphrase) return null;
    return {
      version: 1,
      workerUrl: parsed.workerUrl,
      syncKey: parsed.syncKey,
      passphrase: parsed.passphrase,
      lastSha: typeof parsed.lastSha === "string" && parsed.lastSha ? parsed.lastSha : null,
      lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
      dirty: parsed.dirty === true,
    };
  } catch {
    return null;
  }
}

export function saveSyncConfig(config) {
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(config));
}

export function clearSyncConfig() {
  try {
    localStorage.removeItem(SYNC_CONFIG_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

export function normalizeWorkerBase(value) {
  const text = String(value || "").trim();
  if (!text) throw new Error("请填写 Worker 地址。");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error("Worker 地址格式不正确。");
  }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("Worker 地址必须使用 HTTPS（本地测试可用 localhost）。");
  }
  if (url.username || url.password) throw new Error("Worker 地址不能包含账号或密码。");
  if (url.search || url.hash) throw new Error("Worker 地址不能包含查询参数或片段。");
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/sync")) path = path.slice(0, -5);
  return `${url.origin}${path}`;
}

export function syncEndpoint(workerUrl) {
  return `${normalizeWorkerBase(workerUrl)}/sync`;
}

/**
 * Canonical representation used only to compare local and remote snapshots.
 * Record key order must not matter; the derived fields are excluded.
 */
export function canonicalDataString(data) {
  const records = Object.keys(data?.records || {})
    .sort()
    .map((key) => {
      const record = data.records[key];
      return [
        key,
        {
          date: record.date,
          leave: !!record.leave,
          checkIn: record.checkIn ?? null,
          checkOut: record.checkOut ?? null,
        },
      ];
    });
  return JSON.stringify({
    version: data?.version ?? 1,
    startedAt: data?.startedAt,
    records,
  });
}

export function dataEquals(left, right) {
  return canonicalDataString(left) === canonicalDataString(right);
}

export function recordCount(data) {
  return Object.keys(data?.records || {}).length;
}

async function deriveKey(passphrase, saltBytes, iterations) {
  const cacheKey = `${iterations}:${bytesToBase64(saltBytes)}:${passphrase}`;
  const cached = KEY_CACHE.get(cacheKey);
  if (cached) return cached;
  const cryptoApi = getCrypto();
  const baseKey = await cryptoApi.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const key = await cryptoApi.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  KEY_CACHE.set(cacheKey, key);
  return key;
}

function getCrypto() {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前页面不是安全上下文，无法使用端到端加密。");
  }
  return globalThis.crypto;
}

function createPlainPayload(data) {
  return {
    format: SYNC_FORMAT,
    version: SYNC_FORMAT_VERSION,
    savedAt: new Date().toISOString(),
    data: {
      version: data.version ?? 1,
      startedAt: data.startedAt,
      records: data.records,
    },
  };
}

export async function encryptSyncData(data, passphrase, options = {}) {
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("加密口令至少需要 8 位。");
  }
  const cryptoApi = getCrypto();
  const salt = options.salt ? base64ToBytes(options.salt) : randomBytes(SALT_BYTES);
  if (salt.length !== SALT_BYTES) throw new Error("加密盐长度无效。");
  const iterations = Number.isInteger(options.iterations)
    ? options.iterations
    : DEFAULT_SYNC_ITERATIONS;
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(passphrase, salt, iterations);
  const plaintext = JSON.stringify(createPlainPayload(data));
  const ciphertext = new Uint8Array(
    await cryptoApi.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function decryptSyncData(envelope, passphrase) {
  if (!isEnvelopeShape(envelope)) throw new Error("云端加密数据格式无效。");
  if (typeof passphrase !== "string" || !passphrase) throw new Error("缺少加密口令。");
  const cryptoApi = getCrypto();
  let plaintext;
  try {
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const key = await deriveKey(passphrase, salt, envelope.iterations);
    plaintext = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      base64ToBytes(envelope.ciphertext),
    );
  } catch {
    throw new Error("加密口令不正确，无法解密云端数据。");
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw new Error("云端数据无法解析。");
  }
  if (!payload || payload.format !== SYNC_FORMAT || payload.version !== SYNC_FORMAT_VERSION) {
    throw new Error("云端同步数据版本不兼容。");
  }
  try {
    return normalizeData(payload.data, new Date());
  } catch {
    throw new Error("云端同步数据校验失败。");
  }
}

function isEnvelopeShape(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.v !== 1 || value.kdf !== "PBKDF2-SHA256") return false;
  if (!Number.isInteger(value.iterations) || value.iterations < 10000 || value.iterations > 1000000) {
    return false;
  }
  for (const field of ["salt", "iv", "ciphertext"]) {
    if (typeof value[field] !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value[field])) return false;
  }
  return true;
}

/**
 * Decide what a sync run should do after GET + decrypt.
 * "dirty" means this device has local changes not yet confirmed by the remote.
 */
export function planSync({ local, remote, remoteSha, lastSha, dirty }) {
  if (remote) {
    if (dataEquals(local, remote)) {
      return { action: "mark-synced", sha: remoteSha };
    }
    if (dirty) {
      if (remoteSha && remoteSha === lastSha) {
        return { action: "push", baseSha: remoteSha };
      }
      return { action: "conflict" };
    }
    return { action: "adopt" };
  }
  if (recordCount(local) > 0) {
    return { action: "push", baseSha: null };
  }
  return { action: "mark-synced", sha: null };
}

export async function fetchRemoteSync(config) {
  return requestJson(config, { method: "GET" });
}

export async function pushRemoteSync(config, baseSha, envelope) {
  return requestJson(config, {
    method: "PUT",
    body: JSON.stringify({
      baseSha: baseSha || null,
      envelope,
    }),
  });
}

async function requestJson(config, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(syncEndpoint(config.workerUrl), {
      method: options.method,
      headers: {
        Authorization: `Bearer ${config.syncKey}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body,
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new SyncRequestError(0, "timeout", "连接同步服务超时。");
    }
    throw new SyncRequestError(0, "network", "无法连接同步服务。");
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Leave payload null; the status still tells us enough.
  }

  if (!response.ok) {
    throw new SyncRequestError(
      response.status,
      payload?.error || "http_error",
      payload?.message || `同步服务返回 ${response.status}。`,
    );
  }
  return payload;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
