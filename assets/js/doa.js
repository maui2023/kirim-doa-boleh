// Modular frontend logic for Kirim Doa.
// Architecture note:
// GitHub Pages is static hosting; GitHub Actions is an event-driven runner.
// This module NEVER stores GitHub PATs or database encryption keys.
// It provides:
// 1. Input validation & cryptographic Secret Key utilities (for local simulation).
// 2. Local Simulation Store (sessionStorage only) for interactive MVP testing.
// 3. Modular adapter boundary so a future authenticated backend API can drop in.

const SIM_STORAGE_KEY = "kirim_doa_sim_records_v2";
const SECRET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const DEFAULT_PENDING_LIMIT = 5;

const DEMO_DOA_SEEDS = [
  {
    sender_name: "Hamba Allah (Demo 1)",
    sender_phone: "60123456789",
    category: "Keluarga",
    doa_content:
      "Ya Allah, ampunilah dosa kedua ibu bapaku, sihatkanlah tubuh badan mereka, dan permudahkanlah segala urusan kami sekeluarga di dunia dan akhirat.",
    demo_key: "KRD-DEMO-2026"
  },
  {
    sender_name: "Aisyah (Demo 2)",
    sender_phone: "60134567890",
    category: "Kesihatan",
    doa_content:
      "Ya Allah, Tuhan sekalian manusia, hilangkanlah kesakitan yang ditanggung ibuku dan kurniakanlah kesembuhan yang sempurna tanpa meninggalkan sebarang penyakit.",
    demo_key: "KRD-DEMO-8821"
  },
  {
    sender_name: "Muhammad Hakim (Demo 3)",
    sender_phone: "60145678901",
    category: "Rezeki",
    doa_content:
      "Ya Allah, bukakanlah pintu rezeki yang halal, luas lagi diberkati untuk keluargaku, dan jauhkanlah kami daripada beban hutang serta kesempitan hidup.",
    demo_key: "KRD-DEMO-4419"
  },
  {
    sender_name: "Nurul Iman (Demo 4)",
    sender_phone: "60176543210",
    category: "Jodoh",
    doa_content:
      "Ya Allah, kurniakanlah kepadaku pasangan hidup yang beriman, berakhlak mulia, dan mampu membimbingku menuju keredhaan-Mu pada waktu yang terbaik.",
    demo_key: "KRD-DEMO-5503"
  },
  {
    sender_name: "Ahmad Faiz (Demo 5)",
    sender_phone: "60192345678",
    category: "Keampunan",
    doa_content:
      "Ya Allah, ampunilah segala dosaku yang lalu dan yang akan datang, tetapkanlah hatiku di atas jalan hidayah-Mu, dan matikanlah aku dalam husnul khatimah.",
    demo_key: "KRD-DEMO-9174"
  }
];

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

export function formatPhoneDisplay(normalizedPhone) {
  const digits = (normalizedPhone || "").replace(/\D/g, "");
  const match = /^60(1\d)(\d{3,4})(\d{4})$/.exec(digits);
  if (match) {
    return `+60${match[1]}-${match[2]} ${match[3]}`;
  }
  return digits ? `+${digits}` : "-";
}

export function buildWhatsappRequestUrl(phone, doaId) {
  const refCode = (doaId || "").slice(0, 8).toUpperCase();
  const message =
    "Assalamualaikum. Saya berada di Masjidil Haram dan ingin memohon keizinan " +
    `untuk membacakan doa kiriman anda (Rujukan: ${refCode}). ` +
    "Sila balas dengan Secret Key anda jika bersetuju. Terima kasih.";
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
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

  // Seed 5 demo records in sessionStorage so Baca Doa displays a 5-doa list immediately.
  const baseTime = Date.now();
  const seeded = await Promise.all(
    DEMO_DOA_SEEDS.map(async (seed, index) => ({
      id: generateUuid(),
      sender_name: seed.sender_name,
      sender_phone: seed.sender_phone,
      category: seed.category,
      doa_content: seed.doa_content,
      key_hash: await sha256Hex(seed.demo_key),
      demo_key: seed.demo_key,
      status: "pending",
      created_at: new Date(baseTime - index * 6 * 60 * 1000).toISOString(),
      authorized_at: null,
      read_at: null,
      is_demo: true
    }))
  );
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

export async function requestPendingDoaListSimulation(limit = DEFAULT_PENDING_LIMIT) {
  const records = await loadSimulationRecords();
  const pendingRecords = records
    .filter((r) => r.status === "pending")
    .sort((a, b) => {
      const demoDiff = Number(Boolean(a.is_demo)) - Number(Boolean(b.is_demo));
      if (demoDiff !== 0) {
        return demoDiff;
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

  return pendingRecords.slice(0, Math.max(1, limit)).map((pending) => ({
    id: pending.id,
    category: pending.category,
    status: pending.status,
    created_at: pending.created_at,
    sender_phone_display: formatPhoneDisplay(pending.sender_phone),
    is_demo: Boolean(pending.is_demo),
    demo_key: pending.is_demo ? pending.demo_key || "KRD-DEMO-2026" : null,
    whatsapp_url: buildWhatsappRequestUrl(pending.sender_phone, pending.id)
  }));
}

export async function requestPendingDoaSimulation() {
  const list = await requestPendingDoaListSimulation(1);
  return list[0] || null;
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
