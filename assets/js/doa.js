// Real data & cryptographic client module for Kirim Doa.
// Zero simulation and zero fake/demo data:
// - Reads public encrypted-payload queue from GitHub (data/pending-doa.json, exported from doa.db.enc by GitHub Actions)
//   or from the local Python server (/api/pending).
// - Decrypts doa content client-side using WebCrypto AES-256-GCM with the sender's Secret Key.
// - Writes submissions/completions to doa.db.enc via local server (/api/*), configured Relay URL,
//   or operator-supplied GitHub Token stored only in browser localStorage.

import { APP_CONFIG } from "./config.js";

const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FORMAT_VERSION = "KRD1";
const NONCE_SIZE = 12;
const SETTINGS_STORAGE_KEY = "kirim_doa_connection_settings_v1";

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function validateMalaysianPhone(input) {
  const cleaned = (input || "").replace(/[\s\-()+]/g, "");
  const normalized = cleaned.startsWith("01") ? `60${cleaned.slice(1)}` : cleaned;
  if (!/^601[0-9]{8,9}$/.test(normalized)) {
    return {
      valid: false,
      normalized: "",
      error:
        "Nombor WhatsApp tidak sah. Sila masukkan nombor telefon bimbit Malaysia (contoh: 0123456789)."
    };
  }
  return { valid: true, normalized, error: "" };
}

export function formatPhoneDisplay(normalizedPhone) {
  const digits = (normalizedPhone || "").replace(/\D/g, "");
  const match = /^60(1\d)(\d{3,4})(\d{4})$/.exec(digits);
  if (match) {
    return `+60${match[1]}-${match[2]} ${match[3]}`;
  }
  return digits ? `+${digits}` : "-";
}

export function generateSecretKey() {
  const bytes = new Uint8Array(8);
  window.crypto.getRandomValues(bytes);
  let part1 = "";
  let part2 = "";
  for (let i = 0; i < 4; i += 1) {
    part1 += SECRET_ALPHABET[bytes[i] % SECRET_ALPHABET.length];
    part2 += SECRET_ALPHABET[bytes[i + 4] % SECRET_ALPHABET.length];
  }
  return `KRD-${part1}-${part2}`;
}

export function generateUuid() {
  if (typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  window.crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function sha256Hex(value) {
  const normalized = (value || "").trim().toUpperCase();
  const data = new TextEncoder().encode(normalized);
  const digest = await window.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function bytesToUrlSafeBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
}

function urlSafeBase64ToBytes(token) {
  const normalized = (token || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function derivePayloadCryptoKey(secretKey, usages) {
  const normalized = (secretKey || "").trim().toUpperCase();
  if (!normalized) {
    throw new Error("Secret Key wajib diisi.");
  }
  const material = new TextEncoder().encode(`kirim-doa-payload-v1:${normalized}`);
  const rawKey = await window.crypto.subtle.digest("SHA-256", material);
  return window.crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    usages
  );
}

export async function encryptDoaPayload(senderName, doaContent, secretKey, doaId) {
  const key = await derivePayloadCryptoKey(secretKey, ["encrypt"]);
  const nonce = new Uint8Array(NONCE_SIZE);
  window.crypto.getRandomValues(nonce);

  const encoder = new TextEncoder();
  const plaintext = encoder.encode(
    JSON.stringify({
      sender_name: senderName,
      doa_content: doaContent
    })
  );
  const aad = encoder.encode(doaId);

  const encryptedBuffer = await window.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: aad,
      tagLength: 128
    },
    key,
    plaintext
  );

  const header = encoder.encode(FORMAT_VERSION);
  const encryptedBytes = new Uint8Array(encryptedBuffer);
  const combined = new Uint8Array(header.length + nonce.length + encryptedBytes.length);
  combined.set(header, 0);
  combined.set(nonce, header.length);
  combined.set(encryptedBytes, header.length + nonce.length);

  return bytesToUrlSafeBase64(combined);
}

export async function decryptDoaPayload(token, secretKey, doaId) {
  let blob;
  try {
    blob = urlSafeBase64ToBytes(token);
  } catch {
    throw new Error("Format data doa tersulit tidak sah.");
  }

  const headerBytes = new TextEncoder().encode(FORMAT_VERSION);
  if (blob.length < headerBytes.length + NONCE_SIZE + 16) {
    throw new Error("Data doa tersulit tidak lengkap.");
  }

  for (let i = 0; i < headerBytes.length; i += 1) {
    if (blob[i] !== headerBytes[i]) {
      throw new Error("Versi enkripsi doa tidak disokong.");
    }
  }

  const nonceStart = headerBytes.length;
  const nonceEnd = nonceStart + NONCE_SIZE;
  const nonce = blob.slice(nonceStart, nonceEnd);
  const ciphertext = blob.slice(nonceEnd);

  try {
    const key = await derivePayloadCryptoKey(secretKey, ["decrypt"]);
    const plainBuffer = await window.crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: new TextEncoder().encode(doaId),
        tagLength: 128
      },
      key,
      ciphertext
    );
    const decoded = new TextDecoder().decode(plainBuffer);
    const data = JSON.parse(decoded);
    return {
      sender_name: String(data.sender_name || ""),
      doa_content: String(data.doa_content || "")
    };
  } catch {
    throw new Error("Secret Key tidak sah. Sila semak semula dengan pengirim.");
  }
}

export function getConnectionSettings() {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    const stored = raw ? JSON.parse(raw) : {};
    return {
      relayUrl: (stored.relayUrl || APP_CONFIG.dispatchRelayUrl || "").trim().replace(/\/+$/, ""),
      githubToken: (stored.githubToken || "").trim()
    };
  } catch {
    return {
      relayUrl: (APP_CONFIG.dispatchRelayUrl || "").trim().replace(/\/+$/, ""),
      githubToken: ""
    };
  }
}

export function saveConnectionSettings({ relayUrl = "", githubToken = "" }) {
  const payload = {
    relayUrl: String(relayUrl || "").trim().replace(/\/+$/, ""),
    githubToken: String(githubToken || "").trim()
  };
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage failures in restricted modes.
  }
  return payload;
}

export function clearConnectionSettings() {
  try {
    window.localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function getGithubRepoUrls() {
  const { githubOwner, githubRepo, githubBranch } = APP_CONFIG;
  return {
    rawFeedUrl: `https://raw.githubusercontent.com/${githubOwner}/${githubRepo}/${githubBranch}/data/pending-doa.json`,
    submitWorkflowUrl: `https://github.com/${githubOwner}/${githubRepo}/actions/workflows/submit-doa.yml`,
    unlockWorkflowUrl: `https://github.com/${githubOwner}/${githubRepo}/actions/workflows/unlock-doa.yml`,
    submitDispatchApiUrl: `https://api.github.com/repos/${githubOwner}/${githubRepo}/actions/workflows/submit-doa.yml/dispatches`,
    unlockDispatchApiUrl: `https://api.github.com/repos/${githubOwner}/${githubRepo}/actions/workflows/unlock-doa.yml/dispatches`
  };
}

function getLocalFeedUrl() {
  const isSubPage =
    typeof window !== "undefined" &&
    window.location &&
    window.location.pathname.includes("/pages/");
  return isSubPage ? "../data/pending-doa.json" : "./data/pending-doa.json";
}

function isLocalHostname() {
  if (typeof window === "undefined" || !window.location) {
    return false;
  }
  const proto = window.location.protocol;
  const host = window.location.hostname;
  return (
    proto === "file:" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  );
}

async function detectLocalApiServer() {
  if (typeof window === "undefined" || !window.location || window.location.protocol === "file:") {
    return false;
  }
  if (!isLocalHostname()) {
    return false;
  }
  try {
    const resp = await fetch("/api/health", { cache: "no-store" });
    if (!resp.ok) {
      return false;
    }
    const data = await resp.json();
    return Boolean(data && data.ok);
  } catch {
    return false;
  }
}

export async function fetchPendingDoaFeed() {
  const hasLocalApi = await detectLocalApiServer();
  if (hasLocalApi) {
    const resp = await fetch(`/api/pending?_t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`Gagal memuatkan senarai doa dari pelayan tempatan (${resp.status}).`);
    }
    const data = await resp.json();
    return {
      generated_at: data.generated_at || null,
      total_pending: Number(data.total_pending || 0),
      limit: Number(data.limit || 5),
      items: Array.isArray(data.items) ? data.items : [],
      source: "local-api"
    };
  }

  const { rawFeedUrl } = getGithubRepoUrls();
  const localFeedUrl = getLocalFeedUrl();
  const primaryUrl = isLocalHostname() ? localFeedUrl : rawFeedUrl;
  const fallbackUrl = isLocalHostname() ? rawFeedUrl : localFeedUrl;
  const bust = `_t=${Date.now()}`;

  const tryFetchJson = async (url) => {
    const sep = url.includes("?") ? "&" : "?";
    const resp = await fetch(`${url}${sep}${bust}`, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return resp.json();
  };

  let data;
  let source = isLocalHostname() ? "local-feed" : "github-raw";
  try {
    data = await tryFetchJson(primaryUrl);
  } catch (primaryErr) {
    try {
      data = await tryFetchJson(fallbackUrl);
      source = isLocalHostname() ? "github-raw" : "local-feed";
    } catch {
      throw new Error(
        `Gagal memuatkan senarai doa sebenar daripada GitHub (${primaryErr.message}). Pastikan sambungan internet aktif.`
      );
    }
  }

  return {
    generated_at: data.generated_at || null,
    total_pending: Number(data.total_pending || 0),
    limit: Number(data.limit || 5),
    items: Array.isArray(data.items) ? data.items : [],
    source
  };
}

export async function unlockPendingDoa(pendingItem, secretKey) {
  if (!pendingItem || !pendingItem.id) {
    throw new Error("Rekod doa tidak ditemui.");
  }
  if (!pendingItem.payload_encrypted) {
    throw new Error("Rekod doa ini tidak mempunyai payload tersulit yang sah.");
  }

  const decrypted = await decryptDoaPayload(
    pendingItem.payload_encrypted,
    secretKey,
    pendingItem.id
  );

  return {
    id: pendingItem.id,
    sender_name: decrypted.sender_name,
    category: pendingItem.category,
    doa_content: decrypted.doa_content
  };
}

async function dispatchGithubWorkflow(apiUrl, token, inputs) {
  const resp = await fetch(apiUrl, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    body: JSON.stringify({
      ref: APP_CONFIG.githubBranch,
      inputs
    })
  });

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = errJson.message ? ` (${errJson.message})` : "";
    } catch {
      // Ignore parse error.
    }
    throw new Error(`Gagal menghantar arahan ke GitHub Actions (${resp.status})${detail}.`);
  }
}

async function waitForFeedContains(doaId, shouldExist, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3500));
    try {
      const feed = await fetchPendingDoaFeed();
      const exists = feed.items.some((item) => item.id === doaId);
      if (exists === shouldExist) {
        return true;
      }
    } catch {
      // Ignore transient poll errors while workflow runs.
    }
  }
  return false;
}

export async function getActiveWriteTransport() {
  if (await detectLocalApiServer()) {
    return "local-api";
  }
  const settings = getConnectionSettings();
  if (settings.relayUrl) {
    return "relay";
  }
  if (settings.githubToken) {
    return "github-token";
  }
  return "none";
}

export async function submitDoa({ senderName, senderPhone, category, doaContent }) {
  const phoneCheck = validateMalaysianPhone(senderPhone);
  if (!phoneCheck.valid) {
    throw new Error(phoneCheck.error);
  }
  const name = (senderName || "").trim();
  const content = (doaContent || "").trim();
  const cat = (category || "Umum").trim() || "Umum";
  if (!name) {
    throw new Error("Nama pengirim wajib diisi.");
  }
  if (!content) {
    throw new Error("Kandungan doa wajib diisi.");
  }

  const doaId = generateUuid();
  const secretKey = generateSecretKey();
  const keyHash = await sha256Hex(secretKey);
  const payloadEncrypted = await encryptDoaPayload(name, content, secretKey, doaId);

  const hasLocalApi = await detectLocalApiServer();
  if (hasLocalApi) {
    const resp = await fetch("/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: doaId,
        sender_name: name,
        sender_phone: phoneCheck.normalized,
        category: cat,
        doa_content: content,
        key_hash: keyHash,
        payload_encrypted: payloadEncrypted
      })
    });
    const body = await resp.json();
    if (!resp.ok) {
      throw new Error(body.error || "Gagal menyimpan doa ke pangkalan data.");
    }
    return {
      id: body.id || doaId,
      secretKey,
      status: body.status || "pending",
      createdAt: body.created_at || new Date().toISOString(),
      transport: "local-api",
      syncedToFeed: true
    };
  }

  const settings = getConnectionSettings();
  if (settings.relayUrl) {
    const resp = await fetch(`${settings.relayUrl}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: doaId,
        sender_name: "[Tersulit]",
        sender_phone: phoneCheck.normalized,
        category: cat,
        doa_content: "[Tersulit]",
        key_hash: keyHash,
        payload_encrypted: payloadEncrypted
      })
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(body.error || `Gagal menghantar ke Relay (${resp.status}).`);
    }
    const synced = await waitForFeedContains(doaId, true, 45000);
    return {
      id: doaId,
      secretKey,
      status: "pending",
      createdAt: new Date().toISOString(),
      transport: "relay",
      syncedToFeed: synced
    };
  }

  if (settings.githubToken) {
    const { submitDispatchApiUrl } = getGithubRepoUrls();
    await dispatchGithubWorkflow(submitDispatchApiUrl, settings.githubToken, {
      sender_name: "[Tersulit]",
      sender_phone: phoneCheck.normalized,
      category: cat,
      doa_content: "[Tersulit]",
      doa_id: doaId,
      key_hash: keyHash,
      payload_encrypted: payloadEncrypted
    });
    const synced = await waitForFeedContains(doaId, true, 45000);
    return {
      id: doaId,
      secretKey,
      status: "pending",
      createdAt: new Date().toISOString(),
      transport: "github-token",
      syncedToFeed: synced
    };
  }

  throw new ConfigurationError(
    "Sambungan simpan ke GitHub belum dikonfigurasi pada pelayar ini. Sila buka Tetapan Sambungan (Relay URL / GitHub Token) atau gunakan workflow Submit Doa di GitHub Actions."
  );
}

export async function completeDoa(doaId, secretKey) {
  const normalizedKey = (secretKey || "").trim().toUpperCase();
  if (!doaId || !normalizedKey) {
    throw new Error("ID doa dan Secret Key wajib diisi.");
  }

  const hasLocalApi = await detectLocalApiServer();
  if (hasLocalApi) {
    const resp = await fetch("/api/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: doaId,
        secret_key: normalizedKey
      })
    });
    const body = await resp.json();
    if (!resp.ok) {
      throw new Error(body.error || "Gagal menanda doa selesai.");
    }
    return {
      id: body.id || doaId,
      status: "completed",
      syncedToFeed: true
    };
  }

  const settings = getConnectionSettings();
  if (settings.relayUrl) {
    const resp = await fetch(`${settings.relayUrl}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: doaId,
        secret_key: normalizedKey
      })
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(body.error || `Gagal menghantar status selesai ke Relay (${resp.status}).`);
    }
    const synced = await waitForFeedContains(doaId, false, 45000);
    return {
      id: doaId,
      status: "completed",
      syncedToFeed: synced
    };
  }

  if (settings.githubToken) {
    const { unlockDispatchApiUrl } = getGithubRepoUrls();
    await dispatchGithubWorkflow(unlockDispatchApiUrl, settings.githubToken, {
      doa_id: doaId,
      secret_key: normalizedKey,
      action: "complete"
    });
    const synced = await waitForFeedContains(doaId, false, 45000);
    return {
      id: doaId,
      status: "completed",
      syncedToFeed: synced
    };
  }

  throw new ConfigurationError(
    "Sambungan kemas kini ke GitHub belum dikonfigurasi pada pelayar ini. Sila tetapkan Relay URL / GitHub Token di Tetapan Sambungan."
  );
}
