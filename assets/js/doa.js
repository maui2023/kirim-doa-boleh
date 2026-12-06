// Modular frontend logic for Kirim Doa.
// Architecture note:
// GitHub Pages is static hosting; GitHub Actions is an event-driven runner.
// This module NEVER stores GitHub PATs or database encryption keys.
// It provides:
// 1. Input validation & cryptographic Secret Key utilities (for local simulation).
// 2. Local Simulation Store (sessionStorage only) for interactive MVP testing.
// 3. Modular adapter boundary so a future authenticated backend API can drop in.

const SIM_STORAGE_KEY = "kirim_doa_sim_records_v1";
const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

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

export async function sha256Hex(value) {
  const normalized = (value || "").trim().toUpperCase();
  const data = new TextEncoder().encode(normalized);
  const digest = await window.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateUuid() {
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

async function loadSimulationRecords() {
  try {
    const raw = window.sessionStorage.getItem(SIM_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    return [];
  }

  // Seed one demo record in sessionStorage so Baca Doa can be previewed immediately.
  const demoKey = "KRD-DEMO-2026";
  const demoHash = await sha256Hex(demoKey);
  const seeded = [
    {
      id: generateUuid(),
      sender_name: "Hamba Allah (Demo)",
      sender_phone: "60123456789",
      category: "Keluarga",
      doa_content:
        "Ya Allah, ampunilah dosa kedua ibu bapaku, sihatkanlah tubuh badan mereka, dan permudahkanlah segala urusan kami sekeluarga di dunia dan akhirat.",
      key_hash: demoHash,
      status: "pending",
      created_at: new Date().toISOString(),
      authorized_at: null,
      read_at: null,
      is_demo: true
    }
  ];
  saveSimulationRecords(seeded);
  return seeded;
}

function saveSimulationRecords(records) {
  try {
    window.sessionStorage.setItem(SIM_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

export async function submitDoaSimulation({ senderName, senderPhone, category, doaContent }) {
  const phoneCheck = validateMalaysianPhone(senderPhone);
  if (!phoneCheck.valid) {
    throw new Error(phoneCheck.error);
  }
  const name = (senderName || "").trim();
  const content = (doaContent || "").trim();
  if (!name) {
    throw new Error("Nama pengirim wajib diisi.");
  }
  if (!content) {
    throw new Error("Kandungan doa wajib diisi.");
  }

  const secretKey = generateSecretKey();
  const keyHash = await sha256Hex(secretKey);
  const record = {
    id: generateUuid(),
    sender_name: name,
    sender_phone: phoneCheck.normalized,
    category: (category || "Umum").trim(),
    doa_content: content,
    key_hash: keyHash,
    status: "pending",
    created_at: new Date().toISOString(),
    authorized_at: null,
    read_at: null,
    is_demo: false
  };

  const records = await loadSimulationRecords();
  records.push(record);
  saveSimulationRecords(records);

  return {
    id: record.id,
    secretKey,
    status: record.status,
    createdAt: record.created_at
  };
}

export async function requestPendingDoaSimulation() {
  const records = await loadSimulationRecords();
  const pending = records.find((r) => r.status === "pending");
  if (!pending) {
    return null;
  }

  const message =
    "Assalamualaikum. Saya berada di Masjidil Haram dan ingin memohon keizinan " +
    `untuk membacakan doa kiriman anda (Rujukan: ${pending.id.slice(0, 8).toUpperCase()}). ` +
    "Sila balas dengan Secret Key anda jika bersetuju. Terima kasih.";

  return {
    id: pending.id,
    category: pending.category,
    status: pending.status,
    created_at: pending.created_at,
    is_demo: Boolean(pending.is_demo),
    whatsapp_url: `https://wa.me/${pending.sender_phone}?text=${encodeURIComponent(message)}`
  };
}

export async function unlockDoaSimulation(doaId, secretKey) {
  const records = await loadSimulationRecords();
  const idx = records.findIndex((r) => r.id === doaId);
  if (idx === -1) {
    throw new Error("Rekod doa tidak ditemui.");
  }
  const record = records[idx];
  if (record.status === "completed") {
    throw new Error("Doa ini telah selesai dibaca.");
  }

  const candidateHash = await sha256Hex(secretKey);
  if (candidateHash !== record.key_hash) {
    throw new Error("Secret Key tidak sah. Sila semak semula dengan pengirim.");
  }

  record.status = "authorized";
  record.authorized_at = record.authorized_at || new Date().toISOString();
  records[idx] = record;
  saveSimulationRecords(records);

  return {
    id: record.id,
    sender_name: record.sender_name,
    category: record.category,
    doa_content: record.doa_content,
    status: record.status
  };
}

export async function completeDoaSimulation(doaId, secretKey) {
  const records = await loadSimulationRecords();
  const idx = records.findIndex((r) => r.id === doaId);
  if (idx === -1) {
    throw new Error("Rekod doa tidak ditemui.");
  }
  const record = records[idx];
  const candidateHash = await sha256Hex(secretKey);
  if (candidateHash !== record.key_hash) {
    throw new Error("Secret Key tidak sah.");
  }

  record.status = "completed";
  record.read_at = new Date().toISOString();
  records[idx] = record;
  saveSimulationRecords(records);

  return {
    id: record.id,
    status: record.status,
    read_at: record.read_at
  };
}
