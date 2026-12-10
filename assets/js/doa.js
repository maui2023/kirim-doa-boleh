// Real data & cryptographic client module for Kirim Doa.
// - Reads up to 5 pending prayers via GET /api/pending.
// - Submits prayers via POST /api/submit with client-generated Secret Key & encrypted payload.
// - Decrypts doa content client-side using the sender's Secret Key.
// - Marks prayers completed via POST /api/complete.

import { APP_CONFIG } from "./config.js";

const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FORMAT_VERSION = "KRD1";
const NONCE_SIZE = 12;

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

let resolvedApiBasePromise = null;

async function resolveApiBaseUrl() {
  const localBase = (APP_CONFIG.apiBasePath || "/api").replace(/\/+$/, "");
  const remoteBase = `${(APP_CONFIG.appDomain || "").replace(/\/+$/, "")}${localBase}`;

  if (typeof window === "undefined" || !window.location) {
    return localBase;
  }

  const host = window.location.hostname || "";
  if (host.endsWith(".workers.dev") || window.location.origin === APP_CONFIG.appDomain) {
    return localBase;
  }

  if (!resolvedApiBasePromise) {
    resolvedApiBasePromise = (async () => {
      if (window.location.protocol !== "file:") {
        try {
          const probe = await fetch(`${localBase}/health`, { cache: "no-store" });
          const contentType = probe.headers.get("content-type") || "";
          if (contentType.includes("application/json")) {
            return localBase;
          }
        } catch {
          // Local API unavailable; fall back to deployed API endpoint.
        }
      }
      return APP_CONFIG.appDomain ? remoteBase : localBase;
    })();
  }
  return resolvedApiBasePromise;
}

async function apiUrl(path) {
  const base = await resolveApiBaseUrl();
  return `${base}${path}`;
}

export async function checkApiHealth() {
  const url = await apiUrl("/health");
  const resp = await fetch(url, { cache: "no-store" });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `API tidak tersedia (${resp.status}).`);
  }
  return data;
}

export async function fetchDoaStats() {
  const url = await apiUrl("/stats");
  const resp = await fetch(`${url}?_t=${Date.now()}`, { cache: "no-store" });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Gagal memuatkan statistik doa (${resp.status}).`);
  }
  return data;
}

export async function fetchPendingDoaFeed({
  location = "",
  visibility = "",
  lat = null,
  lng = null
} = {}) {
  const url = await apiUrl("/pending");
  const params = new URLSearchParams({ _t: String(Date.now()) });
  if (location) {
    params.set("location", location);
  }
  if (visibility && visibility !== "all") {
    params.set("visibility", visibility);
  }
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    params.set("lat", String(lat));
    params.set("lng", String(lng));
  }
  const resp = await fetch(`${url}?${params.toString()}`, { cache: "no-store" });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Gagal memuatkan senarai doa (${resp.status}).`);
    err.status = resp.status;
    err.locationInfo = data.location_info || null;
    throw err;
  }
  return {
    generated_at: data.generated_at || null,
    prayer_location: data.prayer_location || null,
    visibility_filter: data.visibility_filter || "all",
    location_verification: data.location_verification || null,
    total_pending: Number(data.total_pending || 0),
    public_pending_count: Number(data.public_pending_count || 0),
    limit: Number(data.limit || 5),
    items: Array.isArray(data.items) ? data.items : []
  };
}

export async function openPublicDoa(pendingItem, coords = null) {
  if (!pendingItem || !pendingItem.id) {
    throw new Error("Rekod doa tidak ditemui.");
  }

  const payload = { doa_id: pendingItem.id };
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    payload.lat = coords.lat;
    payload.lng = coords.lng;
  }

  const url = await apiUrl("/unlock");
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(body.error || "Gagal membuka doa terbuka.");
    err.status = resp.status;
    throw err;
  }

  return {
    id: body.id || pendingItem.id,
    sender_name: body.sender_name,
    category: body.category || pendingItem.category || "Umum",
    prayer_location: body.prayer_location || pendingItem.prayer_location || "Makkah",
    visibility: body.visibility || "public",
    doa_content: body.doa_content
  };
}

export async function unlockPendingDoa(pendingItem, secretKey, coords = null) {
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

  const payload = {
    doa_id: pendingItem.id,
    secret_key: (secretKey || "").trim().toUpperCase()
  };
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    payload.lat = coords.lat;
    payload.lng = coords.lng;
  }

  // Notify backend asynchronously to record authorized_at timestamp without blocking display.
  apiUrl("/unlock")
    .then((url) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      })
    )
    .catch(() => {
      // Non-fatal if background audit update fails offline.
    });

  return {
    id: pendingItem.id,
    sender_name: decrypted.sender_name,
    category: pendingItem.category,
    prayer_location: pendingItem.prayer_location || "Makkah",
    visibility: pendingItem.visibility || "private",
    doa_content: decrypted.doa_content
  };
}

export async function unlockDoaByKey(pendingItems, secretKey, coords = null) {
  const normalizedKey = (secretKey || "").trim().toUpperCase();
  if (!normalizedKey) {
    throw new Error("Secret Key wajib diisi.");
  }

  const items = Array.isArray(pendingItems) ? pendingItems : [];
  for (const item of items) {
    if (!item || !item.id || !item.payload_encrypted) {
      continue;
    }
    try {
      return await unlockPendingDoa(item, normalizedKey, coords);
    } catch {
      // Try next pending item when key does not match this record.
    }
  }

  const payload = { secret_key: normalizedKey };
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    payload.lat = coords.lat;
    payload.lng = coords.lng;
  }

  const url = await apiUrl("/unlock");
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(body.error || "Secret Key tidak sah.");
  }

  return {
    id: body.id,
    sender_name: body.sender_name,
    category: body.category || "Umum",
    prayer_location: body.prayer_location || "Makkah",
    visibility: body.visibility || "private",
    doa_content: body.doa_content
  };
}

export async function submitDoa({
  senderName,
  senderPhone,
  category,
  doaContent,
  prayerLocation = "Makkah",
  visibility = "private"
}) {
  const phoneCheck = validateMalaysianPhone(senderPhone);
  if (!phoneCheck.valid) {
    throw new Error(phoneCheck.error);
  }
  const name = (senderName || "").trim();
  const content = (doaContent || "").trim();
  const cat = (category || "Umum").trim() || "Umum";
  const resolvedLocation =
    String(prayerLocation || "Makkah").trim().toLowerCase() === "madinah" ? "Madinah" : "Makkah";
  const resolvedVisibility =
    String(visibility || "private").trim().toLowerCase() === "public" ? "public" : "private";
  if (!name) {
    throw new Error("Nama pengirim wajib diisi.");
  }
  if (!content) {
    throw new Error("Kandungan doa wajib diisi.");
  }

  const doaId = generateUuid();
  const isPublic = resolvedVisibility === "public";
  const secretKey = isPublic ? "" : generateSecretKey();
  const requestBody = {
    id: doaId,
    sender_name: isPublic ? name : "[Tersulit]",
    sender_phone: phoneCheck.normalized,
    category: cat,
    prayer_location: resolvedLocation,
    visibility: resolvedVisibility,
    doa_content: isPublic ? content : "[Tersulit]"
  };
  if (!isPublic) {
    requestBody.key_hash = await sha256Hex(secretKey);
    requestBody.payload_encrypted = await encryptDoaPayload(name, content, secretKey, doaId);
  }

  const url = await apiUrl("/submit");
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody)
  });

  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(body.error || `Gagal menyimpan doa (${resp.status}).`);
  }

  return {
    id: body.id || doaId,
    secretKey,
    prayerLocation: body.prayer_location || resolvedLocation,
    visibility: body.visibility || resolvedVisibility,
    status: body.status || "pending",
    createdAt: body.created_at || new Date().toISOString()
  };
}

export async function completeDoa(doaId, secretKey = "") {
  const normalizedKey = (secretKey || "").trim().toUpperCase();
  if (!doaId) {
    throw new Error("ID doa wajib diisi.");
  }

  const payload = { doa_id: doaId };
  if (normalizedKey) {
    payload.secret_key = normalizedKey;
  }

  const url = await apiUrl("/complete");
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(body.error || `Gagal menanda doa selesai (${resp.status}).`);
  }

  return {
    id: body.id || doaId,
    status: body.status || "completed",
    readAt: body.read_at || new Date().toISOString()
  };
}
