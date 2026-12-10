import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import worker from "../src/worker.js";

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

/**
 * Minimal D1-compatible wrapper around Node's built-in SQLite engine (DatabaseSync).
 */
function createD1Database() {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  sqlite.exec(migrationSql);

  return {
    prepare(sql) {
      let boundArgs = [];
      const stmtApi = {
        bind(...args) {
          boundArgs = args;
          return stmtApi;
        },
        async first() {
          const stmt = sqlite.prepare(sql);
          const row = stmt.get(...boundArgs);
          return row === undefined ? null : row;
        },
        async all() {
          const stmt = sqlite.prepare(sql);
          const results = stmt.all(...boundArgs);
          return { results };
        },
        async run() {
          const stmt = sqlite.prepare(sql);
          const info = stmt.run(...boundArgs);
          return { success: true, meta: { changes: info.changes } };
        }
      };
      return stmtApi;
    }
  };
}

function createEnv(overrides = {}) {
  return {
    DB: createD1Database(),
    DOA_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    ASSETS: {
      async fetch(req) {
        return new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200 });
      }
    },
    ...overrides
  };
}

test("GET /api/health checks D1 binding and DOA_ENCRYPTION_KEY", async () => {
  const envOk = createEnv();
  const resOk = await worker.fetch(new Request("https://example.workers.dev/api/health"), envOk);
  assert.equal(resOk.status, 200);
  const bodyOk = await resOk.json();
  assert.equal(bodyOk.ok, true);
  assert.equal("runtime" in bodyOk, false);
  assert.equal("encryption_key_configured" in bodyOk, false);

  const envMissingKey = createEnv({ DOA_ENCRYPTION_KEY: "" });
  const resMissing = await worker.fetch(new Request("https://example.workers.dev/api/health"), envMissingKey);
  const bodyMissing = await resMissing.json();
  assert.equal(bodyMissing.ok, false);
  assert.equal("encryption_key_configured" in bodyMissing, false);
});

test("D1 worker API handles submit, 5-item pending list, unlock, complete, and privacy", async () => {
  const env = createEnv();
  const submitted = [];

  for (let i = 0; i < 6; i += 1) {
    const req = new Request("https://example.workers.dev/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sender_name: `Pengirim ${i}`,
        sender_phone: `012345678${i}`,
        category: "Keluarga",
        doa_content: `Kandungan doa rahsia ${i}`
      })
    });
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.id);
    assert.match(data.secret_key, /^KRD-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
    submitted.push(data);
  }

  // Pending feed returns max 5 earliest items (FIFO), with encrypted payload and no plaintext PII
  const pendingRes = await worker.fetch(
    new Request("https://example.workers.dev/api/pending?lat=21.4225&lng=39.8262"),
    env
  );
  assert.equal(pendingRes.status, 200);
  const feed = await pendingRes.json();
  assert.equal(feed.total_pending, 6);
  assert.equal(feed.items.length, 5);
  assert.deepEqual(
    feed.items.map((item) => item.id),
    submitted.slice(0, 5).map((item) => item.id)
  );

  const firstItem = feed.items[0];
  assert.equal(firstItem.id, submitted[0].id);
  assert.equal("sender_name" in firstItem, false);
  assert.equal("doa_content" in firstItem, false);
  assert.equal("key_hash" in firstItem, false);
  assert.ok(firstItem.sender_phone_display.startsWith("+60"));
  assert.ok(firstItem.whatsapp_url.startsWith("https://wa.me/60"));
  assert.ok(firstItem.payload_encrypted.length > 20);

  // Wrong Secret Key rejected
  const badUnlockRes = await worker.fetch(
    new Request("https://example.workers.dev/api/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: submitted[0].id,
        secret_key: "KRD-WRONG-0000",
        lat: 21.4225,
        lng: 39.8262
      })
    }),
    env
  );
  assert.equal(badUnlockRes.status, 403);

  // Correct Secret Key unlocks earliest item
  const goodUnlockRes = await worker.fetch(
    new Request("https://example.workers.dev/api/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: submitted[0].id,
        secret_key: submitted[0].secret_key,
        lat: 21.4225,
        lng: 39.8262
      })
    }),
    env
  );
  assert.equal(goodUnlockRes.status, 200);
  const unlocked = await goodUnlockRes.json();
  assert.equal(unlocked.status, "authorized");
  assert.equal(unlocked.sender_name, "Pengirim 0");
  assert.equal(unlocked.doa_content, "Kandungan doa rahsia 0");

  // Unlocked (authorized) item remains in pending list until completed
  const pendingUnlockedRes = await worker.fetch(
    new Request("https://example.workers.dev/api/pending?lat=21.4225&lng=39.8262"),
    env
  );
  assert.equal(pendingUnlockedRes.status, 200);
  const feedUnlocked = await pendingUnlockedRes.json();
  assert.equal(feedUnlocked.total_pending, 6);
  const authorizedItem = feedUnlocked.items.find((item) => item.id === submitted[0].id);
  assert.ok(authorizedItem);
  assert.equal(authorizedItem.status, "authorized");

  // Complete removes earliest item from pending list and surfaces the 6th item
  const completeRes = await worker.fetch(
    new Request("https://example.workers.dev/api/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doa_id: submitted[0].id, secret_key: submitted[0].secret_key })
    }),
    env
  );
  assert.equal(completeRes.status, 200);

  const pendingAfterRes = await worker.fetch(
    new Request("https://example.workers.dev/api/pending?lat=21.4225&lng=39.8262"),
    env
  );
  const feedAfter = await pendingAfterRes.json();
  assert.equal(feedAfter.total_pending, 5);
  assert.equal(feedAfter.items.some((item) => item.id === submitted[0].id), false);
  assert.deepEqual(
    feedAfter.items.map((item) => item.id),
    submitted.slice(1, 6).map((item) => item.id)
  );
});

test("Client WebCrypto (assets/js/doa.js) integrates end-to-end with Worker D1 API", async () => {
  const env = createEnv();

  globalThis.window = {
    crypto: webcrypto,
    location: { protocol: "https:", hostname: "kirim-doa-boleh.mauisabily.workers.dev", pathname: "/pages/read-doa.html" }
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input).startsWith("/")
      ? `https://kirim-doa-boleh.mauisabily.workers.dev${input}`
      : String(input);
    return worker.fetch(new Request(url, init), env);
  };

  const clientDoa = await import("../assets/js/doa.js");

  const sub = await clientDoa.submitDoa({
    senderName: "Khadijah",
    senderPhone: "019-222 3344",
    category: "Kesihatan",
    doaContent: "Semoga dikurniakan kesembuhan sepenuhnya."
  });
  assert.match(sub.secretKey, /^KRD-/);

  const makkahCoords = { lat: 21.4225, lng: 39.8262 };
  const feed = await clientDoa.fetchPendingDoaFeed(makkahCoords);
  assert.equal(feed.total_pending, 1);
  assert.equal(feed.items[0].sender_phone_display, "+6019-222 3344");
  assert.ok(feed.items[0].whatsapp_url.startsWith("https://wa.me/60192223344?text="));

  const unlocked = await clientDoa.unlockPendingDoa(feed.items[0], sub.secretKey, makkahCoords);
  assert.equal(unlocked.sender_name, "Khadijah");
  assert.equal(unlocked.doa_content, "Semoga dikurniakan kesembuhan sepenuhnya.");

  await clientDoa.completeDoa(feed.items[0].id, sub.secretKey);
  const feedAfter = await clientDoa.fetchPendingDoaFeed(makkahCoords);
  assert.equal(feedAfter.total_pending, 0);
});

test("Worker handles CORS preflight and extensionless/root asset paths without redirects", async () => {
  const env = createEnv();

  const preflight = await worker.fetch(
    new Request("https://kirim-doa-boleh.mauisabily.workers.dev/api/submit", { method: "OPTIONS" }),
    env
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");

  const rootRes = await worker.fetch(new Request("https://kirim-doa-boleh.mauisabily.workers.dev/"), env);
  assert.equal(await rootRes.text(), "ASSET:/index.html");

  const extlessRes = await worker.fetch(
    new Request("https://kirim-doa-boleh.mauisabily.workers.dev/pages/submit-doa"),
    env
  );
  assert.equal(await extlessRes.text(), "ASSET:/pages/submit-doa.html");

  const htmlRes = await worker.fetch(
    new Request("https://kirim-doa-boleh.mauisabily.workers.dev/pages/submit-doa.html"),
    env
  );
  assert.equal(await htmlRes.text(), "ASSET:/pages/submit-doa.html");
});

test("unlockDoaByKey and /api/unlock support key-only lookup and completed status message", async () => {
  const env = createEnv();

  globalThis.window = {
    crypto: webcrypto,
    location: { protocol: "https:", hostname: "kirim-doa-boleh.mauisabily.workers.dev", pathname: "/pages/read-doa.html" }
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input).startsWith("/")
      ? `https://kirim-doa-boleh.mauisabily.workers.dev${input}`
      : String(input);
    return worker.fetch(new Request(url, init), env);
  };

  const clientDoa = await import("../assets/js/doa.js");

  const first = await clientDoa.submitDoa({
    senderName: "Ahmad",
    senderPhone: "012-111 2222",
    category: "Keluarga",
    doaContent: "Doa pertama."
  });
  const second = await clientDoa.submitDoa({
    senderName: "Siti",
    senderPhone: "013-333 4444",
    category: "Rezeki",
    doaContent: "Doa kedua untuk dibuka terus dengan key."
  });

  const makkahCoords = { lat: 21.4225, lng: 39.8262 };
  const feed = await clientDoa.fetchPendingDoaFeed(makkahCoords);
  assert.equal(feed.items.length, 2);

  // Unlock second item directly via key without selecting it first
  const unlockedSecond = await clientDoa.unlockDoaByKey(
    feed.items,
    second.secretKey.toLowerCase(),
    makkahCoords
  );
  assert.equal(unlockedSecond.id, second.id);
  assert.equal(unlockedSecond.sender_name, "Siti");
  assert.equal(unlockedSecond.doa_content, "Doa kedua untuk dibuka terus dengan key.");

  // Complete second doa, then verify key-only unlock reports it as completed
  await clientDoa.completeDoa(second.id, second.secretKey);
  const feedAfterComplete = await clientDoa.fetchPendingDoaFeed(makkahCoords);
  assert.equal(feedAfterComplete.items.length, 1);
  assert.equal(feedAfterComplete.items[0].id, first.id);

  await assert.rejects(
    () => clientDoa.unlockDoaByKey(feedAfterComplete.items, second.secretKey, makkahCoords),
    /Doa ini telah selesai dibaca\./
  );

  // Unknown key reports invalid key
  await assert.rejects(
    () => clientDoa.unlockDoaByKey(feedAfterComplete.items, "KRD-0000-ZZZZ", makkahCoords),
    /Secret Key tidak sah\./
  );
});

test("GET /api/stats and fetchDoaStats return accurate pending and completed counts", async () => {
  const env = createEnv();

  globalThis.window = {
    crypto: webcrypto,
    location: { protocol: "https:", hostname: "kirim-doa-boleh.mauisabily.workers.dev", pathname: "/index.html" }
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input).startsWith("/")
      ? `https://kirim-doa-boleh.mauisabily.workers.dev${input}`
      : String(input);
    return worker.fetch(new Request(url, init), env);
  };

  const clientDoa = await import("../assets/js/doa.js");

  const emptyStats = await clientDoa.fetchDoaStats();
  assert.equal(emptyStats.pending_count, 0);
  assert.equal(emptyStats.completed_count, 0);
  assert.equal(emptyStats.total_submitted, 0);

  const d1 = await clientDoa.submitDoa({
    senderName: "Ali",
    senderPhone: "012-111 2222",
    category: "Keluarga",
    doaContent: "Doa 1."
  });
  const d2 = await clientDoa.submitDoa({
    senderName: "Badrul",
    senderPhone: "013-333 4444",
    category: "Rezeki",
    doaContent: "Doa 2."
  });

  // Verify 90-day retention window on submitted records
  const rowD1 = await env.DB.prepare("SELECT created_at, expires_at FROM doa WHERE id = ?")
    .bind(d1.id)
    .first();
  const retentionDays = (Date.parse(rowD1.expires_at) - Date.parse(rowD1.created_at)) / (24 * 60 * 60 * 1000);
  assert.equal(Math.round(retentionDays), 90);

  const statsPending = await clientDoa.fetchDoaStats();
  assert.equal(statsPending.pending_count, 2);
  assert.equal(statsPending.completed_count, 0);
  assert.equal(statsPending.total_submitted, 2);

  await clientDoa.completeDoa(d1.id, d1.secretKey);
  // Repeated complete call must not double-count total_completed
  await clientDoa.completeDoa(d1.id, d1.secretKey);

  const statsAfterOneComplete = await clientDoa.fetchDoaStats();
  assert.equal(statsAfterOneComplete.pending_count, 1);
  assert.equal(statsAfterOneComplete.completed_count, 1);
  assert.equal(statsAfterOneComplete.total_submitted, 2);

  // Deleting old completed row from doa must not reduce cumulative doa_stats
  await env.DB.prepare("DELETE FROM doa WHERE id = ?").bind(d1.id).run();
  const statsAfterPurge = await clientDoa.fetchDoaStats();
  assert.equal(statsAfterPurge.pending_count, 1);
  assert.equal(statsAfterPurge.completed_count, 1);
  assert.equal(statsAfterPurge.total_submitted, 2);

  // Verify d2 is still counted
  assert.ok(d2.id);
});

test("DOA_TEMPLATES use {nama} placeholders without -ku or kami", async () => {
  const { DOA_TEMPLATES } = await import("../assets/js/templates.js");
  assert.equal(DOA_TEMPLATES.length, 10);

  for (const tpl of DOA_TEMPLATES) {
    assert.ok(tpl.content.includes("{nama}"), `Template ${tpl.id} missing {nama}`);
    assert.ok(!/\b\w+ku\b/i.test(tpl.content), `Template ${tpl.id} still has -ku: ${tpl.content}`);
    assert.ok(!/\bkami\b/i.test(tpl.content), `Template ${tpl.id} still has kami: ${tpl.content}`);
  }

  const byId = Object.fromEntries(DOA_TEMPLATES.map((t) => [t.id, t.content]));
  assert.ok(byId[2].includes("{nama} dan pasangannya"));
  assert.ok(byId[5].includes("{nama} dan pasangannya"));
  assert.ok(byId[6].includes("kesakitan {nama}"));
  assert.ok(byId[9].includes("keluarga {nama}"));
});

test("Geofencing 100km, Saudi Geo-IP fallback, and Makkah/Madinah zone filtering", async () => {
  const env = createEnv();

  const submitMakkahRes = await worker.fetch(
    new Request("https://example.workers.dev/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sender_name: "Umar",
        sender_phone: "0121112222",
        category: "Keluarga",
        prayer_location: "Makkah",
        visibility: "private",
        doa_content: "Doa di Makkah."
      })
    }),
    env
  );
  assert.equal(submitMakkahRes.status, 200);
  const makkahDoa = await submitMakkahRes.json();
  assert.equal(makkahDoa.prayer_location, "Makkah");
  assert.equal(makkahDoa.visibility, "private");

  const submitMadinahRes = await worker.fetch(
    new Request("https://example.workers.dev/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sender_name: "Zainab",
        sender_phone: "0132223333",
        category: "Rezeki",
        prayer_location: "Madinah",
        visibility: "public",
        doa_content: "Doa di Madinah."
      })
    }),
    env
  );
  assert.equal(submitMadinahRes.status, 200);
  const madinahDoa = await submitMadinahRes.json();
  assert.equal(madinahDoa.prayer_location, "Madinah");
  assert.equal(madinahDoa.visibility, "public");

  // 1. No GPS & non-SA country rejected with 403 and includes location_info
  const blockedNoLoc = await worker.fetch(
    new Request("https://example.workers.dev/api/pending"),
    env
  );
  assert.equal(blockedNoLoc.status, 403);
  const blockedBody = await blockedNoLoc.json();
  assert.ok("location_info" in blockedBody);

  // 2. Malaysia GPS coordinates rejected with 403 and reports GPS distance info
  const blockedMyReq = new Request("https://example.workers.dev/api/pending?lat=3.139&lng=101.6869", {
    headers: { "CF-Connecting-IP": "10.0.0.1" }
  });
  Object.defineProperty(blockedMyReq, "cf", { value: { country: "MY", city: "Kuala Lumpur" } });
  const blockedMyGps = await worker.fetch(blockedMyReq, env);
  assert.equal(blockedMyGps.status, 403);
  const blockedMyBody = await blockedMyGps.json();
  assert.equal(blockedMyBody.location_info.cf_country, "MY");
  assert.equal(blockedMyBody.location_info.cf_city, "Kuala Lumpur");
  assert.ok(blockedMyBody.location_info.gps_info.distance_makkah_km > 6000);

  const blockedUnlock = await worker.fetch(
    new Request("https://example.workers.dev/api/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doa_id: makkahDoa.id,
        secret_key: makkahDoa.secret_key,
        lat: 3.139,
        lng: 101.6869
      })
    }),
    env
  );
  assert.equal(blockedUnlock.status, 403);

  // 3. Madinah GPS auto-filters to Madinah zone
  const madinahGpsRes = await worker.fetch(
    new Request("https://example.workers.dev/api/pending?lat=24.4672&lng=39.6112"),
    env
  );
  assert.equal(madinahGpsRes.status, 200);
  const madinahFeed = await madinahGpsRes.json();
  assert.equal(madinahFeed.location_verification.mode, "gps");
  assert.equal(madinahFeed.location_verification.detected_zone, "Madinah");
  assert.equal(madinahFeed.location_verification.requires_zone_selection, false);
  assert.equal(madinahFeed.prayer_location, "Madinah");
  assert.equal(madinahFeed.items.length, 1);
  assert.equal(madinahFeed.items[0].id, madinahDoa.id);

  // 4. Saudi Geo-IP with GPS >100km away prompts Makkah/Madinah zone selection when location is not chosen yet
  const saPromptReq = new Request("https://example.workers.dev/api/pending?lat=24.7136&lng=46.6753", {
    headers: { "Content-Type": "application/json" }
  });
  Object.defineProperty(saPromptReq, "cf", { value: { country: "SA", city: "Riyadh" } });
  const saPromptRes = await worker.fetch(saPromptReq, env);
  assert.equal(saPromptRes.status, 200);
  const saPromptFeed = await saPromptRes.json();
  assert.equal(saPromptFeed.location_verification.mode, "geoip_sa");
  assert.equal(saPromptFeed.location_verification.requires_zone_selection, true);
  assert.equal(saPromptFeed.prayer_location, null);
  assert.ok(saPromptFeed.location_verification.gps_info.distance_makkah_km > 100);
  assert.equal(saPromptFeed.location_verification.ip_info.city, "Riyadh");

  // 4b. Saudi Geo-IP fallback with selected location loads that zone
  const saReq = new Request("https://example.workers.dev/api/pending?location=Makkah", {
    headers: { "Content-Type": "application/json" }
  });
  Object.defineProperty(saReq, "cf", { value: { country: "SA", city: "Riyadh" } });
  const saRes = await worker.fetch(saReq, env);
  assert.equal(saRes.status, 200);
  const saFeed = await saRes.json();
  assert.equal(saFeed.location_verification.mode, "geoip_sa");
  assert.equal(saFeed.location_verification.detected_zone, null);
  assert.equal(saFeed.location_verification.requires_zone_selection, false);
  assert.equal(saFeed.prayer_location, "Makkah");
  assert.equal(saFeed.items.length, 1);
  assert.equal(saFeed.items[0].id, makkahDoa.id);

  // 4c. Saudi VPN IP (e.g. 146.70.167.70) where Cloudflare cf.country is AE but RIPE RDAP is SA
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("rdap.db.ripe.net/ip/146.70.167.70")) {
      return new Response(
        JSON.stringify({ country: "SA", name: "M247-Saudi-Arabia" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const vpnReq = new Request("https://example.workers.dev/api/pending?lat=3.139&lng=101.6869", {
      headers: { "CF-Connecting-IP": "146.70.167.70" }
    });
    Object.defineProperty(vpnReq, "cf", { value: { country: "AE", city: "Dubai" } });
    const vpnRes = await worker.fetch(vpnReq, env);
    assert.equal(vpnRes.status, 200);
    const vpnFeed = await vpnRes.json();
    assert.equal(vpnFeed.location_verification.mode, "geoip_sa");
    assert.equal(vpnFeed.location_verification.requires_zone_selection, true);
    assert.equal(vpnFeed.location_verification.ip_info.country, "SA");
    assert.equal(vpnFeed.location_verification.ip_info.rdap_name, "M247-Saudi-Arabia");
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. Saudi Geo-IP fallback also allows unlock
  const saUnlockReq = new Request("https://example.workers.dev/api/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      doa_id: makkahDoa.id,
      secret_key: makkahDoa.secret_key
    })
  });
  Object.defineProperty(saUnlockReq, "cf", { value: { country: "SA" } });
  const saUnlockRes = await worker.fetch(saUnlockReq, env);
  assert.equal(saUnlockRes.status, 200);
  const saUnlocked = await saUnlockRes.json();
  assert.equal(saUnlocked.prayer_location, "Makkah");
});

test("Public doas can be filtered, opened without key, and completed without key while private stays protected", async () => {
  const env = createEnv();

  globalThis.window = {
    crypto: webcrypto,
    location: { protocol: "https:", hostname: "kirim-doa-boleh.mauisabily.workers.dev", pathname: "/pages/read-doa.html" }
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input).startsWith("/")
      ? `https://kirim-doa-boleh.mauisabily.workers.dev${input}`
      : String(input);
    return worker.fetch(new Request(url, init), env);
  };

  const clientDoa = await import("../assets/js/doa.js");

  const privDoa = await clientDoa.submitDoa({
    senderName: "Salman",
    senderPhone: "012-100 2000",
    category: "Keluarga",
    prayerLocation: "Makkah",
    visibility: "private",
    doaContent: "Doa rahsia private."
  });
  const pubMakkah = await clientDoa.submitDoa({
    senderName: "Aminah",
    senderPhone: "013-300 4000",
    category: "Rezeki",
    prayerLocation: "Makkah",
    visibility: "public",
    doaContent: "Doa terbuka di Makkah untuk dibaca tanpa key."
  });
  const pubMadinah = await clientDoa.submitDoa({
    senderName: "Bilal",
    senderPhone: "014-500 6000",
    category: "Kesihatan",
    prayerLocation: "Madinah",
    visibility: "public",
    doaContent: "Doa terbuka di Madinah untuk dibaca tanpa key."
  });
  assert.match(privDoa.secretKey, /^KRD-/);
  assert.equal(pubMakkah.secretKey, "");
  assert.equal(pubMadinah.secretKey, "");

  const makkahCoords = { lat: 21.4225, lng: 39.8262 };

  // Filter visibility=public across all locations
  const allPublicFeed = await clientDoa.fetchPendingDoaFeed({
    location: "all",
    visibility: "public",
    ...makkahCoords
  });
  assert.equal(allPublicFeed.visibility_filter, "public");
  assert.equal(allPublicFeed.prayer_location, "all");
  assert.equal(allPublicFeed.total_pending, 2);
  assert.equal(allPublicFeed.public_pending_count, 2);
  assert.deepEqual(
    allPublicFeed.items.map((item) => item.id),
    [pubMakkah.id, pubMadinah.id]
  );
  assert.equal(allPublicFeed.items[0].visibility, "public");
  assert.equal(allPublicFeed.items[0].can_open_without_key, true);
  assert.equal("doa_content" in allPublicFeed.items[0], false);
  assert.equal("sender_name" in allPublicFeed.items[0], false);

  // Filter visibility=private in Makkah
  const privateFeed = await clientDoa.fetchPendingDoaFeed({
    location: "Makkah",
    visibility: "private",
    ...makkahCoords
  });
  assert.equal(privateFeed.total_pending, 1);
  assert.equal(privateFeed.public_pending_count, 1);
  assert.equal(privateFeed.items[0].id, privDoa.id);
  assert.equal(privateFeed.items[0].can_open_without_key, false);

  // Private doa cannot be opened or completed without a key
  await assert.rejects(
    () => clientDoa.openPublicDoa(privateFeed.items[0], makkahCoords),
    /Secret Key wajib diisi/
  );
  await assert.rejects(
    () => clientDoa.completeDoa(privDoa.id),
    /Secret Key wajib diisi/
  );

  // Public doa can be opened WITHOUT key
  const openedPublic = await clientDoa.openPublicDoa(allPublicFeed.items[0], makkahCoords);
  assert.equal(openedPublic.id, pubMakkah.id);
  assert.equal(openedPublic.sender_name, "Aminah");
  assert.equal(openedPublic.doa_content, "Doa terbuka di Makkah untuk dibaca tanpa key.");
  assert.equal(openedPublic.visibility, "public");

  // Public doa can also be completed WITHOUT key
  const completedPublic = await clientDoa.completeDoa(pubMakkah.id);
  assert.equal(completedPublic.status, "completed");

  const remainingPublic = await clientDoa.fetchPendingDoaFeed({
    location: "all",
    visibility: "public",
    ...makkahCoords
  });
  assert.equal(remainingPublic.total_pending, 1);
  assert.equal(remainingPublic.items[0].id, pubMadinah.id);

  // Legacy public doa stored with [Tersulit] cannot be opened without key, but still opens with key
  const legacyId = webcrypto.randomUUID();
  const legacyKey = "KRD-ABCD-2345";
  const legacyHash = await clientDoa.sha256Hex(legacyKey);
  const legacyEncrypted = await clientDoa.encryptDoaPayload(
    "Hafiz",
    "Doa terbuka versi lama.",
    legacyKey,
    legacyId
  );
  const legacySubmitRes = await worker.fetch(
    new Request("https://example.workers.dev/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: legacyId,
        sender_name: "[Tersulit]",
        sender_phone: "0198765432",
        category: "Umum",
        prayer_location: "Makkah",
        visibility: "public",
        doa_content: "[Tersulit]",
        key_hash: legacyHash,
        payload_encrypted: legacyEncrypted
      })
    }),
    env
  );
  assert.equal(legacySubmitRes.status, 200);

  const makkahPublicFeed = await clientDoa.fetchPendingDoaFeed({
    location: "Makkah",
    visibility: "public",
    ...makkahCoords
  });
  assert.equal(makkahPublicFeed.items.length, 1);
  assert.equal(makkahPublicFeed.items[0].can_open_without_key, false);

  await assert.rejects(
    () => clientDoa.openPublicDoa(makkahPublicFeed.items[0], makkahCoords),
    /memerlukan Secret Key/
  );
  const unlockedLegacy = await clientDoa.unlockDoaByKey(
    makkahPublicFeed.items,
    legacyKey,
    makkahCoords
  );
  assert.equal(unlockedLegacy.sender_name, "Hafiz");
  assert.equal(unlockedLegacy.doa_content, "Doa terbuka versi lama.");
});

