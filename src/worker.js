/**
 * Cloudflare Worker backend + Cloudflare D1 API for Kirim Doa.
 * - Encryption key DOA_ENCRYPTION_KEY is read strictly from Worker Secrets (env.DOA_ENCRYPTION_KEY).
 * - Stores records in Cloudflare D1 (env.DB) with AES-256-GCM encrypted phone numbers
 *   and Secret-Key-encrypted doa payloads.
 */

const FORMAT_VERSION = "KRD1";
const NONCE_SIZE = 12;
const KEY_SIZE = 32;
const MIN_PASSPHRASE_LENGTH = 16;
const MAX_NAME_LENGTH = 100;
const MAX_CATEGORY_LENGTH = 60;
const MAX_DOA_LENGTH = 2000;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_FEED_LIMIT = 5;
const DEFAULT_PUBLIC_FEED_LIMIT = 100;
const GEOFENCE_RADIUS_KM = 100;
const HOLY_ZONES = {
  Makkah: { lat: 21.4225, lng: 39.8262 },
  Madinah: { lat: 24.4672, lng: 39.6112 }
};
const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

const MY_PHONE_RE = /^601[0-9]{8,9}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Reader-Lat, X-Reader-Lng"
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS
    }
  });
}

function bytesToUrlSafeBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
}

function urlSafeBase64ToBytes(token) {
  const normalized = String(token || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqualHex(a, b) {
  const left = String(a || "").trim().toLowerCase();
  const right = String(b || "").trim().toLowerCase();
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

async function sha256Hex(value) {
  const digest = await sha256Bytes(textEncoder.encode(value));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function loadMasterCryptoKey(keyStr, usages) {
  const raw = String(keyStr || "").trim();
  if (!raw) {
    console.error("Server configuration error: DOA_ENCRYPTION_KEY is missing or empty.");
    throw new HttpError(500, "Ralat konfigurasi pelayan.");
  }

  let keyBytes = null;

  // 1. 64-char hex (32 bytes)
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    keyBytes = new Uint8Array(KEY_SIZE);
    for (let i = 0; i < KEY_SIZE; i += 1) {
      keyBytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
  }

  // 2. Base64 / URL-safe base64 decoding to 32 bytes
  if (!keyBytes) {
    try {
      const decoded = urlSafeBase64ToBytes(raw);
      if (decoded.length === KEY_SIZE) {
        keyBytes = decoded;
      }
    } catch {
      // Fall through to passphrase derivation.
    }
  }

  // 3. Passphrase >= 16 characters
  if (!keyBytes) {
    if (raw.length < MIN_PASSPHRASE_LENGTH) {
      console.error("Server configuration error: DOA_ENCRYPTION_KEY is shorter than minimum length.");
      throw new HttpError(500, "Ralat konfigurasi pelayan.");
    }
    keyBytes = await sha256Bytes(textEncoder.encode(`kirim-doa-aes256-gcm-v1:${raw}`));
  }

  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, usages);
}

async function encryptTextWithKey(plaintext, cryptoKey, aadText) {
  const nonce = new Uint8Array(NONCE_SIZE);
  crypto.getRandomValues(nonce);
  const header = textEncoder.encode(FORMAT_VERSION);
  const cipherBuffer = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: textEncoder.encode(aadText),
      tagLength: 128
    },
    cryptoKey,
    textEncoder.encode(plaintext)
  );
  const cipherBytes = new Uint8Array(cipherBuffer);
  const combined = new Uint8Array(header.length + nonce.length + cipherBytes.length);
  combined.set(header, 0);
  combined.set(nonce, header.length);
  combined.set(cipherBytes, header.length + nonce.length);
  return bytesToUrlSafeBase64(combined);
}

async function decryptTextWithKey(token, cryptoKey, aadText) {
  let blob;
  try {
    blob = urlSafeBase64ToBytes(token);
  } catch {
    throw new HttpError(500, "Token teks tersulit tidak sah.");
  }

  const headerBytes = textEncoder.encode(FORMAT_VERSION);
  if (blob.length < headerBytes.length + NONCE_SIZE + 16) {
    throw new HttpError(500, "Payload teks tersulit rosak atau terpotong.");
  }
  for (let i = 0; i < headerBytes.length; i += 1) {
    if (blob[i] !== headerBytes[i]) {
      throw new HttpError(500, "Versi enkripsi tidak disokong.");
    }
  }

  const nonce = blob.slice(headerBytes.length, headerBytes.length + NONCE_SIZE);
  const ciphertext = blob.slice(headerBytes.length + NONCE_SIZE);
  try {
    const plainBuffer = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: textEncoder.encode(aadText),
        tagLength: 128
      },
      cryptoKey,
      ciphertext
    );
    return textDecoder.decode(plainBuffer);
  } catch {
    throw new HttpError(500, "Gagal menyahsulit data pangkalan data.");
  }
}

function generateSecretKey() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let part1 = "";
  let part2 = "";
  for (let i = 0; i < 4; i += 1) {
    part1 += SECRET_ALPHABET[bytes[i] % SECRET_ALPHABET.length];
    part2 += SECRET_ALPHABET[bytes[i + 4] % SECRET_ALPHABET.length];
  }
  return `KRD-${part1}-${part2}`;
}

async function encryptPayloadWithSecretKey(senderName, doaContent, secretKey, doaId) {
  const normalized = String(secretKey || "").trim().toUpperCase();
  const rawKey = await sha256Bytes(textEncoder.encode(`kirim-doa-payload-v1:${normalized}`));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  return encryptTextWithKey(
    JSON.stringify({ sender_name: senderName, doa_content: doaContent }),
    cryptoKey,
    doaId
  );
}

async function decryptPayloadWithSecretKey(token, secretKey, doaId) {
  const normalized = String(secretKey || "").trim().toUpperCase();
  const rawKey = await sha256Bytes(textEncoder.encode(`kirim-doa-payload-v1:${normalized}`));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const decoded = await decryptTextWithKey(token, cryptoKey, doaId);
  return JSON.parse(decoded);
}

function validateMalaysianPhone(phone) {
  const cleaned = String(phone || "").replace(/[\s\-()+]/g, "");
  const normalized = cleaned.startsWith("01") ? `60${cleaned.slice(1)}` : cleaned;
  if (!MY_PHONE_RE.test(normalized)) {
    throw new HttpError(
      400,
      "Nombor WhatsApp tidak sah. Sila masukkan nombor telefon bimbit Malaysia yang sah (contoh: 0123456789)."
    );
  }
  return normalized;
}

function formatPhoneDisplay(normalizedPhone) {
  const digits = String(normalizedPhone || "").replace(/\D/g, "");
  const match = /^60(1\d)(\d{3,4})(\d{4})$/.exec(digits);
  if (match) {
    return `+60${match[1]}-${match[2]} ${match[3]}`;
  }
  return digits ? `+${digits}` : "-";
}

function normalizePrayerLocation(value) {
  const cleaned = String(value || "Makkah").trim().toLowerCase();
  if (!cleaned || cleaned === "makkah") {
    return "Makkah";
  }
  if (cleaned === "madinah") {
    return "Madinah";
  }
  throw new HttpError(400, "Lokasi bacaan doa tidak sah. Pilih Makkah atau Madinah.");
}

function normalizeVisibility(value) {
  const cleaned = String(value || "private").trim().toLowerCase();
  if (!cleaned || cleaned === "private") {
    return "private";
  }
  if (cleaned === "public" || cleaned === "terbuka") {
    return "public";
  }
  throw new HttpError(400, "Mod privasi tidak sah. Pilih private atau public.");
}

function normalizeVisibilityFilter(value) {
  const cleaned = String(value || "").trim().toLowerCase();
  if (!cleaned || cleaned === "all" || cleaned === "semua") {
    return null;
  }
  if (cleaned === "public" || cleaned === "terbuka") {
    return "public";
  }
  if (cleaned === "private") {
    return "private";
  }
  throw new HttpError(400, "Penapis mod privasi tidak sah. Pilih all, public, atau private.");
}

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function matchHolyZoneByCoords(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }
  let best = null;
  for (const [zone, coords] of Object.entries(HOLY_ZONES)) {
    const distanceKm = haversineDistanceKm(lat, lng, coords.lat, coords.lng);
    if (distanceKm <= GEOFENCE_RADIUS_KM && (!best || distanceKm < best.distanceKm)) {
      best = { zone, distanceKm };
    }
  }
  return best;
}

const RDAP_CACHE = new Map();
const RDAP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RDAP_CACHE_MAX = 500;

function isPublicClientIp(ip) {
  const cleaned = String(ip || "").trim();
  if (!cleaned) {
    return false;
  }
  if (
    cleaned === "127.0.0.1" ||
    cleaned === "::1" ||
    cleaned.startsWith("10.") ||
    cleaned.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(cleaned)
  ) {
    return false;
  }
  return /^[0-9a-fA-F:.]+$/.test(cleaned);
}

async function lookupRdapIpCountry(ip) {
  if (!isPublicClientIp(ip)) {
    return null;
  }
  const now = Date.now();
  const cached = RDAP_CACHE.get(ip);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 2000) : null;
  try {
    const resp = await fetch(`https://rdap.db.ripe.net/ip/${encodeURIComponent(ip)}`, {
      headers: { Accept: "application/rdap+json, application/json" },
      signal: controller ? controller.signal : undefined
    });
    if (!resp.ok) {
      return null;
    }
    const data = await resp.json();
    const result = {
      country: String(data?.country || "").trim().toUpperCase(),
      name: String(data?.name || "").trim()
    };
    if (RDAP_CACHE.size >= RDAP_CACHE_MAX) {
      const oldestKey = RDAP_CACHE.keys().next().value;
      if (oldestKey) {
        RDAP_CACHE.delete(oldestKey);
      }
    }
    RDAP_CACHE.set(ip, { value: result, expiresAt: now + RDAP_CACHE_TTL_MS });
    return result;
  } catch {
    return null;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function buildIpLocationLabel({ clientIp, cfCountry, cfCity, rdap }) {
  const parts = [];
  if (cfCity) {
    parts.push(cfCity);
  }
  if (rdap?.country === "SA") {
    parts.push(rdap.name ? `Arab Saudi (${rdap.name})` : "Arab Saudi (SA)");
  } else if (cfCountry) {
    parts.push(cfCountry === "SA" ? "Arab Saudi (SA)" : cfCountry);
  }
  if (clientIp) {
    parts.push(clientIp);
  }
  return parts.join(" • ") || "Lokasi rangkaian tidak dikenal pasti";
}

async function verifyReaderLocation(request, env, body = null) {
  const url = new URL(request.url);
  const rawLat =
    body?.lat ?? url.searchParams.get("lat") ?? request.headers.get("X-Reader-Lat");
  const rawLng =
    body?.lng ?? url.searchParams.get("lng") ?? request.headers.get("X-Reader-Lng");

  let gpsInfo = null;
  if (
    rawLat !== null &&
    rawLat !== undefined &&
    rawLat !== "" &&
    rawLng !== null &&
    rawLng !== undefined &&
    rawLng !== ""
  ) {
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      const distMakkah = Math.round(haversineDistanceKm(lat, lng, HOLY_ZONES.Makkah.lat, HOLY_ZONES.Makkah.lng) * 10) / 10;
      const distMadinah = Math.round(haversineDistanceKm(lat, lng, HOLY_ZONES.Madinah.lat, HOLY_ZONES.Madinah.lng) * 10) / 10;
      gpsInfo = {
        lat: Math.round(lat * 10000) / 10000,
        lng: Math.round(lng * 10000) / 10000,
        distance_makkah_km: distMakkah,
        distance_madinah_km: distMadinah
      };
      const matched = matchHolyZoneByCoords(lat, lng);
      if (matched) {
        return {
          allowed: true,
          mode: "gps",
          detectedZone: matched.zone,
          distanceKm: Math.round(matched.distanceKm * 10) / 10,
          gpsInfo,
          ipInfo: null
        };
      }
    }
  }

  const cfCountry = String(request.cf?.country || "").trim().toUpperCase();
  const cfCity = String(request.cf?.city || "").trim();
  const clientIp = String(request.headers.get("CF-Connecting-IP") || "").trim();

  if (cfCountry === "SA") {
    const ipInfo = {
      ip: clientIp || null,
      country: "SA",
      cf_country: "SA",
      city: cfCity || null,
      label: buildIpLocationLabel({ clientIp, cfCountry: "SA", cfCity, rdap: null })
    };
    return {
      allowed: true,
      mode: "geoip_sa",
      detectedZone: null,
      distanceKm: null,
      gpsInfo,
      ipInfo
    };
  }

  const rdap = clientIp ? await lookupRdapIpCountry(clientIp) : null;
  if (rdap?.country === "SA") {
    const ipInfo = {
      ip: clientIp || null,
      country: "SA",
      cf_country: cfCountry || null,
      city: cfCity || null,
      rdap_name: rdap.name || null,
      label: buildIpLocationLabel({ clientIp, cfCountry, cfCity, rdap })
    };
    return {
      allowed: true,
      mode: "geoip_sa",
      detectedZone: null,
      distanceKm: null,
      gpsInfo,
      ipInfo
    };
  }

  if (
    env?.ALLOW_LOCAL_DEV === "true" ||
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1"
  ) {
    return {
      allowed: true,
      mode: "local_dev",
      detectedZone: null,
      distanceKm: null,
      gpsInfo,
      ipInfo: {
        ip: clientIp || "127.0.0.1",
        country: cfCountry || "LOCAL",
        city: cfCity || "Localhost",
        label: "Mod Pembangunan Tempatan"
      }
    };
  }

  throw new HttpError(
    403,
    "Akses bacaan doa terhad kepada pembaca di Tanah Suci (Makkah/Madinah) atau melalui IP Arab Saudi sahaja.",
    {
      location_info: {
        ip: clientIp || null,
        cf_country: cfCountry || null,
        cf_city: cfCity || null,
        rdap_country: rdap?.country || null,
        rdap_name: rdap?.name || null,
        ip_label: buildIpLocationLabel({ clientIp, cfCountry, cfCity, rdap }),
        gps_info: gpsInfo
      }
    }
  );
}

function buildWhatsappRequestUrl(phone, doaId, prayerLocation = "Makkah") {
  const place = prayerLocation === "Madinah" ? "Masjid Nabawi" : "Masjidil Haram";
  const message =
    `Assalamualaikum. Saya berada di ${place} dan ingin memohon keizinan ` +
    `untuk membacakan doa kiriman anda (Rujukan: ${doaId.slice(0, 8).toUpperCase()}). ` +
    "Sila balas dengan Secret Key anda jika bersetuju. Terima kasih.";
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

async function ensureSchema(db) {
  if (!db) {
    console.error("Server configuration error: DB binding is not configured.");
    throw new HttpError(500, "Ralat konfigurasi pelayan.");
  }
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS doa (
        id TEXT PRIMARY KEY,
        sender_name TEXT NOT NULL,
        sender_phone_encrypted TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Umum',
        prayer_location TEXT NOT NULL DEFAULT 'Makkah' CHECK (prayer_location IN ('Makkah', 'Madinah')),
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
        doa_content TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        payload_encrypted TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'authorized', 'completed')),
        created_at TEXT NOT NULL,
        authorized_at TEXT,
        read_at TEXT,
        expires_at TEXT NOT NULL
      )`
    )
    .run();
  const tableInfo = await db.prepare("PRAGMA table_info(doa)").all();
  const cols = new Set((tableInfo?.results || []).map((col) => col.name));
  if (cols.size > 0 && !cols.has("prayer_location")) {
    await db
      .prepare("ALTER TABLE doa ADD COLUMN prayer_location TEXT NOT NULL DEFAULT 'Makkah'")
      .run();
  }
  if (cols.size > 0 && !cols.has("visibility")) {
    await db
      .prepare("ALTER TABLE doa ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'")
      .run();
  }
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_doa_status_created ON doa (status, created_at)")
    .run();
  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS idx_doa_status_location_created ON doa (status, prayer_location, created_at)"
    )
    .run();
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_doa_expires_at ON doa (expires_at)")
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS doa_stats (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        total_submitted INTEGER NOT NULL DEFAULT 0,
        total_completed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO doa_stats (id, total_submitted, total_completed, updated_at)
       SELECT
         1,
         COUNT(*),
         COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0),
         ?
       FROM doa`
    )
    .bind(nowIso)
    .run();
}

async function readJsonBody(request) {
  let data;
  try {
    data = await request.json();
  } catch {
    throw new HttpError(400, "Format JSON tidak sah.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpError(400, "Payload JSON mesti berbentuk objek.");
  }
  return data;
}

async function handleHealth(env) {
  let dbOk = false;
  if (env.DB) {
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      dbOk = true;
    } catch {
      dbOk = false;
    }
  }
  const hasKeyProp = typeof env.DOA_ENCRYPTION_KEY === "string";
  const keyNonEmpty = hasKeyProp && env.DOA_ENCRYPTION_KEY.trim().length > 0;
  return jsonResponse({
    ok: dbOk && keyNonEmpty
  });
}

async function handleStats(env) {
  await ensureSchema(env.DB);
  const nowIso = new Date().toISOString();

  const pendingRow = await env.DB.prepare(
    `SELECT COUNT(*) AS pending_count
     FROM doa
     WHERE status IN ('pending', 'authorized') AND expires_at > ?`
  )
    .bind(nowIso)
    .first();

  const statsRow = await env.DB.prepare(
    `SELECT total_submitted, total_completed
     FROM doa_stats
     WHERE id = 1`
  ).first();

  return jsonResponse({
    pending_count: Number(pendingRow?.pending_count || 0),
    completed_count: Number(statsRow?.total_completed || 0),
    total_submitted: Number(statsRow?.total_submitted || 0)
  });
}

async function handlePending(request, env) {
  await ensureSchema(env.DB);
  const locationCheck = await verifyReaderLocation(request, env);
  const nowIso = new Date().toISOString();
  const url = new URL(request.url);
  const requestedLocation = url.searchParams.get("location");
  const requestedVisibility = normalizeVisibilityFilter(url.searchParams.get("visibility"));
  const normalizedReqLoc = requestedLocation ? requestedLocation.trim().toLowerCase() : "";
  const activeLocation =
    normalizedReqLoc === "all" || normalizedReqLoc === "semua"
      ? "all"
      : requestedLocation && requestedLocation.trim()
        ? normalizePrayerLocation(requestedLocation)
        : locationCheck.detectedZone;

  const feedLimit = requestedVisibility === "public" ? DEFAULT_PUBLIC_FEED_LIMIT : DEFAULT_FEED_LIMIT;

  if (!activeLocation) {
    return jsonResponse({
      generated_at: nowIso,
      prayer_location: null,
      visibility_filter: requestedVisibility || "all",
      location_verification: {
        mode: locationCheck.mode,
        detected_zone: null,
        requires_zone_selection: true,
        distance_km: null,
        gps_info: locationCheck.gpsInfo || null,
        ip_info: locationCheck.ipInfo || null
      },
      total_pending: 0,
      public_pending_count: 0,
      limit: feedLimit,
      items: []
    });
  }

  const masterKey = await loadMasterCryptoKey(env.DOA_ENCRYPTION_KEY, ["decrypt"]);

  let baseWhereSql = "status IN ('pending', 'authorized') AND expires_at > ?";
  const baseParams = [nowIso];
  if (activeLocation && activeLocation !== "all") {
    baseWhereSql += " AND prayer_location = ?";
    baseParams.push(activeLocation);
  }

  const publicCountRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM doa WHERE ${baseWhereSql} AND visibility = 'public'`
  )
    .bind(...baseParams)
    .first();

  let whereSql = baseWhereSql;
  const countParams = [...baseParams];
  if (requestedVisibility) {
    whereSql += " AND visibility = ?";
    countParams.push(requestedVisibility);
  }

  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM doa WHERE ${whereSql}`
  )
    .bind(...countParams)
    .first();

  const { results } = await env.DB.prepare(
    `SELECT id, sender_name, sender_phone_encrypted, category, prayer_location, visibility,
            doa_content, payload_encrypted, status, created_at
     FROM doa
     WHERE ${whereSql}
     ORDER BY created_at ASC
     LIMIT ?`
  )
    .bind(...countParams, feedLimit)
    .all();

  const items = [];
  for (const row of results || []) {
    const phone = await decryptTextWithKey(row.sender_phone_encrypted, masterKey, row.id);
    const rowLocation = row.prayer_location || "Makkah";
    const rawVis = String(row.visibility || "private").trim().toLowerCase();
    const rowVisibility = rawVis === "public" || rawVis === "terbuka" ? "public" : "private";
    const canOpenWithoutKey =
      rowVisibility === "public" &&
      Boolean(row.sender_name && row.sender_name !== "[Tersulit]") &&
      Boolean(row.doa_content && row.doa_content !== "[Tersulit]");
    items.push({
      id: row.id,
      category: row.category,
      prayer_location: rowLocation,
      visibility: rowVisibility,
      can_open_without_key: canOpenWithoutKey,
      status: row.status,
      created_at: row.created_at,
      sender_phone_display: formatPhoneDisplay(phone),
      whatsapp_url: buildWhatsappRequestUrl(phone, row.id, rowLocation),
      payload_encrypted: row.payload_encrypted
    });
  }

  return jsonResponse({
    generated_at: nowIso,
    prayer_location: activeLocation || null,
    visibility_filter: requestedVisibility || "all",
    location_verification: {
      mode: locationCheck.mode,
      detected_zone: locationCheck.detectedZone,
      requires_zone_selection: false,
      distance_km: locationCheck.distanceKm ?? null,
      gps_info: locationCheck.gpsInfo || null,
      ip_info: locationCheck.ipInfo || null
    },
    total_pending: Number(countRow?.total || 0),
    public_pending_count: Number(publicCountRow?.total || 0),
    limit: feedLimit,
    items
  });
}

async function handleSubmit(request, env) {
  await ensureSchema(env.DB);
  const masterKey = await loadMasterCryptoKey(env.DOA_ENCRYPTION_KEY, ["encrypt"]);
  const body = await readJsonBody(request);

  const name = String(body.sender_name || "").trim();
  const content = String(body.doa_content || "").trim();
  const category = String(body.category || "Umum").trim() || "Umum";
  const prayerLocation = normalizePrayerLocation(body.prayer_location);
  const visibility = normalizeVisibility(body.visibility);
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `Nama pengirim wajib diisi (maksimum ${MAX_NAME_LENGTH} aksara).`);
  }
  if (!content || content.length > MAX_DOA_LENGTH) {
    throw new HttpError(400, `Kandungan doa wajib diisi (maksimum ${MAX_DOA_LENGTH} aksara).`);
  }
  if (category.length > MAX_CATEGORY_LENGTH) {
    throw new HttpError(400, `Kategori tidak boleh melebihi ${MAX_CATEGORY_LENGTH} aksara.`);
  }
  const phone = validateMalaysianPhone(body.sender_phone);

  const requestedId = body.id ? String(body.id).trim() : "";
  if (requestedId && !UUID_RE.test(requestedId)) {
    throw new HttpError(400, "UUID doa tidak sah.");
  }
  const doaId = requestedId || crypto.randomUUID();

  let keyHash;
  let payloadEncrypted;
  let generatedSecretKey = "";

  if (body.key_hash !== undefined || body.payload_encrypted !== undefined) {
    const candidateHash = String(body.key_hash || "").trim().toLowerCase();
    const candidatePayload = String(body.payload_encrypted || "").trim();
    if (!SHA256_HEX_RE.test(candidateHash)) {
      throw new HttpError(400, "key_hash tidak sah.");
    }
    if (!candidatePayload) {
      throw new HttpError(400, "payload_encrypted wajib diisi.");
    }
    keyHash = candidateHash;
    payloadEncrypted = candidatePayload;
  } else {
    generatedSecretKey = generateSecretKey();
    keyHash = await sha256Hex(generatedSecretKey);
    payloadEncrypted = await encryptPayloadWithSecretKey(
      name,
      content,
      generatedSecretKey,
      doaId
    );
  }

  const phoneEncrypted = await encryptTextWithKey(phone, masterKey, doaId);
  const now = new Date();
  const expires = new Date(now.getTime() + DEFAULT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const createdAt = now.toISOString();
  const expiresAt = expires.toISOString();

  await env.DB.prepare(
    `INSERT INTO doa (
      id, sender_name, sender_phone_encrypted, category, prayer_location, visibility,
      doa_content, key_hash, payload_encrypted, status, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  )
    .bind(
      doaId,
      name,
      phoneEncrypted,
      category,
      prayerLocation,
      visibility,
      content,
      keyHash,
      payloadEncrypted,
      createdAt,
      expiresAt
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO doa_stats (id, total_submitted, total_completed, updated_at)
     VALUES (1, 1, 0, ?)
     ON CONFLICT(id) DO UPDATE SET
       total_submitted = total_submitted + 1,
       updated_at = excluded.updated_at`
  )
    .bind(createdAt)
    .run();

  const responsePayload = {
    id: doaId,
    status: "pending",
    prayer_location: prayerLocation,
    visibility,
    created_at: createdAt
  };
  if (generatedSecretKey && visibility !== "public") {
    responsePayload.secret_key = generatedSecretKey;
  }
  return jsonResponse(responsePayload);
}

async function handleUnlock(request, env) {
  await ensureSchema(env.DB);
  const body = await readJsonBody(request);
  await verifyReaderLocation(request, env, body);
  const doaId = String(body.doa_id || "").trim();
  const secretKey = String(body.secret_key || "").trim().toUpperCase();

  let row;
  if (!secretKey) {
    if (!doaId) {
      throw new HttpError(400, "Secret Key wajib diisi.");
    }
    row = await env.DB.prepare(
      `SELECT id, sender_name, category, prayer_location, visibility, doa_content, payload_encrypted, key_hash, status, expires_at
       FROM doa WHERE id = ?`
    )
      .bind(doaId)
      .first();
    if (!row) {
      throw new HttpError(404, "Rekod doa tidak ditemui.");
    }
    const rowVis = String(row.visibility || "private").trim().toLowerCase();
    if (rowVis !== "public" && rowVis !== "terbuka") {
      throw new HttpError(400, "Secret Key wajib diisi untuk membuka doa private.");
    }
    if (row.status === "completed") {
      throw new HttpError(403, "Doa ini telah selesai dibaca.");
    }
    if (row.expires_at <= new Date().toISOString()) {
      throw new HttpError(403, "Rekod doa ini telah tamat tempoh.");
    }
    if (!row.sender_name || row.sender_name === "[Tersulit]" || !row.doa_content || row.doa_content === "[Tersulit]") {
      throw new HttpError(400, "Doa terbuka ini memerlukan Secret Key daripada pos pengirim.");
    }
  } else {
    const candidateHash = await sha256Hex(secretKey);
    row = doaId
      ? await env.DB.prepare(
          `SELECT id, sender_name, category, prayer_location, visibility, doa_content, payload_encrypted, key_hash, status, expires_at
           FROM doa WHERE id = ?`
        )
          .bind(doaId)
          .first()
      : await env.DB.prepare(
          `SELECT id, sender_name, category, prayer_location, visibility, doa_content, payload_encrypted, key_hash, status, expires_at
           FROM doa WHERE key_hash = ?`
        )
          .bind(candidateHash)
          .first();

    if (!row) {
      throw new HttpError(doaId ? 404 : 403, doaId ? "Rekod doa tidak ditemui." : "Secret Key tidak sah.");
    }
    if (!constantTimeEqualHex(candidateHash, row.key_hash)) {
      throw new HttpError(403, "Secret Key tidak sah.");
    }
    if (row.status === "completed") {
      throw new HttpError(403, "Doa ini telah selesai dibaca.");
    }
    if (row.expires_at <= new Date().toISOString()) {
      throw new HttpError(403, "Rekod doa ini telah tamat tempoh.");
    }
  }

  let senderName = row.sender_name;
  let doaContent = row.doa_content;
  if (secretKey && row.payload_encrypted && (senderName === "[Tersulit]" || doaContent === "[Tersulit]")) {
    const decrypted = await decryptPayloadWithSecretKey(row.payload_encrypted, secretKey, row.id);
    senderName = decrypted.sender_name || senderName;
    doaContent = decrypted.doa_content || doaContent;
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE doa
     SET status = 'authorized', authorized_at = COALESCE(authorized_at, ?)
     WHERE id = ? AND status = 'pending'`
  )
    .bind(nowIso, row.id)
    .run();

  return jsonResponse({
    id: row.id,
    sender_name: senderName,
    category: row.category,
    prayer_location: row.prayer_location || "Makkah",
    visibility: row.visibility || "private",
    doa_content: doaContent,
    status: "authorized",
    authorized_at: nowIso
  });
}

async function handleComplete(request, env) {
  await ensureSchema(env.DB);
  const body = await readJsonBody(request);
  const doaId = String(body.doa_id || "").trim();
  const secretKey = String(body.secret_key || "").trim().toUpperCase();
  if (!doaId) {
    throw new HttpError(400, "ID doa wajib diisi.");
  }

  const row = await env.DB.prepare("SELECT id, visibility, key_hash, status, read_at FROM doa WHERE id = ?")
    .bind(doaId)
    .first();
  if (!row) {
    throw new HttpError(404, "Rekod doa tidak ditemui.");
  }

  const rowVis = String(row.visibility || "private").trim().toLowerCase();
  const isPublicWithoutKey = (rowVis === "public" || rowVis === "terbuka") && !secretKey;
  if (!isPublicWithoutKey) {
    if (!secretKey) {
      throw new HttpError(400, "ID doa dan Secret Key wajib diisi.");
    }
    const candidateHash = await sha256Hex(secretKey);
    if (!constantTimeEqualHex(candidateHash, row.key_hash)) {
      throw new HttpError(403, "Secret Key tidak sah.");
    }
  }

  const nowIso = new Date().toISOString();
  const updateRes = await env.DB.prepare(
    `UPDATE doa
     SET status = 'completed',
         authorized_at = COALESCE(authorized_at, ?),
         read_at = COALESCE(read_at, ?)
     WHERE id = ? AND status != 'completed'`
  )
    .bind(nowIso, nowIso, row.id)
    .run();

  if (Number(updateRes?.meta?.changes || 0) > 0) {
    await env.DB.prepare(
      `INSERT INTO doa_stats (id, total_submitted, total_completed, updated_at)
       VALUES (1, 0, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         total_completed = total_completed + 1,
         updated_at = excluded.updated_at`
    )
      .bind(nowIso)
      .run();
  }

  return jsonResponse({
    id: row.id,
    status: "completed",
    read_at: row.read_at || nowIso
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      try {
        if (request.method === "GET" && url.pathname === "/api/health") {
          return await handleHealth(env);
        }
        if (request.method === "GET" && url.pathname === "/api/stats") {
          return await handleStats(env);
        }
        if (request.method === "GET" && url.pathname === "/api/pending") {
          return await handlePending(request, env);
        }
        if (request.method === "POST" && url.pathname === "/api/submit") {
          return await handleSubmit(request, env);
        }
        if (request.method === "POST" && url.pathname === "/api/unlock") {
          return await handleUnlock(request, env);
        }
        if (request.method === "POST" && url.pathname === "/api/complete") {
          return await handleComplete(request, env);
        }
        return jsonResponse({ error: "Endpoint tidak ditemui." }, 404);
      } catch (err) {
        if (err instanceof HttpError) {
          const errorBody = err.details
            ? { error: err.message, ...err.details }
            : { error: err.message };
          return jsonResponse(errorBody, err.status);
        }
        return jsonResponse({ error: err.message || "Ralat pelayan dalaman." }, 500);
      }
    }

    if (env.ASSETS) {
      let targetUrl = url;
      if (url.pathname === "/") {
        targetUrl = new URL("/index.html", url);
      } else if (url.pathname.startsWith("/pages/") && !url.pathname.endsWith(".html")) {
        targetUrl = new URL(`${url.pathname.replace(/\/+$/, "")}.html`, url);
      }
      if (targetUrl !== url) {
        return env.ASSETS.fetch(new Request(targetUrl.toString(), request));
      }
      return env.ASSETS.fetch(request);
    }

    return new Response("Not found", { status: 404 });
  }
};
