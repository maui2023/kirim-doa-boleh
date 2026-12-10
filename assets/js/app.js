import { AMALAN_HARIAN, DOA_CATEGORIES, DOA_TEMPLATES } from "./templates.js";
import {
  checkApiHealth,
  completeDoa,
  fetchDoaStats,
  fetchPendingDoaFeed,
  openPublicDoa,
  submitDoa,
  unlockDoaByKey,
  validateMalaysianPhone
} from "./doa.js";

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  const isSubPage = window.location.pathname.includes("/pages/");
  const swPath = isSubPage ? "../service-worker.js" : "./service-worker.js";
  navigator.serviceWorker.register(swPath).catch(() => {
    // Non-fatal if offline or unsupported context.
  });
}

function showToast(message, variant = "success") {
  const toastEl = document.getElementById("appToast");
  const toastBody = document.getElementById("appToastBody");
  if (!toastEl || !toastBody || !window.bootstrap) {
    return;
  }
  toastEl.classList.remove("text-bg-success", "text-bg-danger", "text-bg-warning");
  toastEl.classList.add(`text-bg-${variant}`);
  toastBody.textContent = message;
  const instance = window.bootstrap.Toast.getOrCreateInstance(toastEl, { delay: 3600 });
  instance.show();
}

function formatDoaTimestamp(isoString) {
  if (!isoString) {
    return "";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  try {
    return date.toLocaleString("ms-MY", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

function initSubmitPage() {
  const form = document.getElementById("submitDoaForm");
  if (!form) {
    return;
  }

  const categorySelect = document.getElementById("doaCategory");
  const templateSelect = document.getElementById("doaTemplate");
  const contentInput = document.getElementById("doaContent");
  const charCount = document.getElementById("doaCharCount");
  const nameInput = document.getElementById("senderName");
  const phoneInput = document.getElementById("senderPhone");
  const confirmModalEl = document.getElementById("confirmSubmitModal");
  const confirmSubmitMessage = document.getElementById("confirmSubmitMessage");
  const confirmBtn = document.getElementById("confirmSubmitBtn");
  const summaryEl = document.getElementById("confirmSummary");
  const resultCard = document.getElementById("secretKeyResultCard");
  const syncStatusEl = document.getElementById("submitSyncStatus");
  const secretKeyDisplay = document.getElementById("generatedSecretKey");
  const copyKeyBtn = document.getElementById("copySecretKeyBtn");
  const privateKeyNotice = document.getElementById("privateKeyNotice");
  const shareCountdownText = document.getElementById("shareCountdownText");
  const socialSharePanel = document.getElementById("socialSharePanel");
  const socialShareHint = document.getElementById("socialShareHint");
  const shareWhatsappBtn = document.getElementById("shareWhatsappBtn");
  const shareThreadsBtn = document.getElementById("shareThreadsBtn");
  const copyShareTextBtn = document.getElementById("copyShareTextBtn");
  const shareNativeBtn = document.getElementById("shareNativeBtn");
  const statusBannerEl = document.getElementById("connectionStatusBanner");
  const statusTextEl = document.getElementById("connectionStatusText");

  checkApiHealth()
    .then((health) => {
      if (!statusTextEl || !statusBannerEl) {
        return;
      }
      if (health.ok) {
        statusTextEl.textContent =
          "Sistem sedia menerima kiriman doa. Kandungan doa dilindungi secara peribadi dan boleh terus dilihat oleh pembaca lain.";
      } else {
        statusBannerEl.classList.remove("alert-light");
        statusBannerEl.classList.add("alert-warning");
        statusTextEl.textContent =
          "Perkhidmatan sedang diselenggara buat sementara waktu. Sila cuba sebentar lagi.";
      }
    })
    .catch(() => {
      // Non-fatal; submit action will surface any real API error.
    });

  DOA_CATEGORIES.forEach((cat) => {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = cat;
    categorySelect.appendChild(opt);
  });

  DOA_TEMPLATES.forEach((tpl) => {
    const opt = document.createElement("option");
    opt.value = String(tpl.id);
    opt.textContent = `${tpl.title} (${tpl.category})`;
    templateSelect.appendChild(opt);
  });

  const updateCharCount = () => {
    charCount.textContent = `${contentInput.value.length} / 2000 aksara`;
  };
  contentInput.addEventListener("input", updateCharCount);
  updateCharCount();

  let lastAppliedNameToken = "";

  const formatTemplateWithSender = (rawContent, senderName) => {
    const token = (senderName || "").trim() || "[Nama Pengirim]";
    return {
      text: rawContent.replaceAll("{nama}", token),
      token
    };
  };

  templateSelect.addEventListener("change", () => {
    const selected = DOA_TEMPLATES.find((t) => String(t.id) === templateSelect.value);
    if (selected) {
      const formatted = formatTemplateWithSender(selected.content, nameInput.value);
      contentInput.value = formatted.text;
      lastAppliedNameToken = formatted.token;
      categorySelect.value = selected.category;
      updateCharCount();
    } else {
      lastAppliedNameToken = "";
    }
  });

  nameInput.addEventListener("input", () => {
    if (!lastAppliedNameToken || !contentInput.value.includes(lastAppliedNameToken)) {
      return;
    }
    const nextToken = nameInput.value.trim() || "[Nama Pengirim]";
    if (nextToken !== lastAppliedNameToken) {
      contentInput.value = contentInput.value.replaceAll(lastAppliedNameToken, nextToken);
      lastAppliedNameToken = nextToken;
      updateCharCount();
    }
  });

  let pendingPayload = null;
  let lastSubmissionShareInfo = null;
  let shareCountdownTimer = null;
  const confirmModal = confirmModalEl ? new window.bootstrap.Modal(confirmModalEl) : null;

  function buildShareText({ secretKey, prayerLocation, visibility }) {
    const appUrl =
      window.location.origin && window.location.origin !== "null"
        ? new URL("../", window.location.href).href
        : "https://kirim-doa-boleh.mauisabily.workers.dev/";
    const publicReadUrl =
      window.location.origin && window.location.origin !== "null"
        ? new URL("./read-doa.html?visibility=public", window.location.href).href
        : "https://kirim-doa-boleh.mauisabily.workers.dev/pages/read-doa.html?visibility=public";
    const placeLabel = prayerLocation === "Madinah" ? "Madinah" : "Makkah";

    if (visibility === "public") {
      return {
        appUrl: publicReadUrl,
        text: `Assalamualaikum, jom bantu bacakan doa saya di ${placeLabel}. Boleh buka terus tanpa key di: ${publicReadUrl}`
      };
    }

    return {
      appUrl,
      text: `Assalamualaikum, jom bantu bacakan doa kiriman sahabat di Tanah Suci. Buka di: ${appUrl}`
    };
  }

  function configureSocialSharePanel(shareInfo) {
    const { text } = buildShareText(shareInfo);
    if (shareWhatsappBtn) {
      shareWhatsappBtn.href = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    }
    if (shareThreadsBtn) {
      shareThreadsBtn.href = `https://www.threads.net/intent/post?text=${encodeURIComponent(text)}`;
    }
    if (shareNativeBtn) {
      shareNativeBtn.classList.toggle("d-none", typeof navigator.share !== "function");
    }
    if (socialShareHint) {
      socialShareHint.textContent =
        shareInfo.visibility === "public"
          ? "Mod Terbuka: Pembaca di Tanah Suci boleh terus membuka dan membacakan doa anda tanpa perlu memasukkan Secret Key."
          : "Mod Private: Pos hanya mengandungi pautan dan ayat promosi Kirim Doa Boleh (tanpa Secret Key).";
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const phoneCheck = validateMalaysianPhone(phoneInput.value);
    const trimmedName = nameInput.value.trim();
    if (!trimmedName) {
      showToast("Sila masukkan nama pengirim.", "danger");
      nameInput.focus();
      return;
    }
    if (!phoneCheck.valid) {
      showToast(phoneCheck.error, "danger");
      phoneInput.focus();
      return;
    }

    if (contentInput.value.includes("[Nama Pengirim]") || contentInput.value.includes("{nama}")) {
      contentInput.value = contentInput.value
        .replaceAll("[Nama Pengirim]", trimmedName)
        .replaceAll("{nama}", trimmedName);
      lastAppliedNameToken = trimmedName;
      updateCharCount();
    }

    if (!contentInput.value.trim()) {
      showToast("Sila masukkan kandungan doa.", "danger");
      contentInput.focus();
      return;
    }
    if (contentInput.value.includes("[Nama Pengirim]") || contentInput.value.includes("{nama}")) {
      showToast("Sila gantikan penanda nama pengirim di dalam teks doa.", "danger");
      contentInput.focus();
      return;
    }

    const selectedLocation =
      document.querySelector('input[name="prayerLocation"]:checked')?.value || "Makkah";
    const selectedVisibility =
      document.querySelector('input[name="doaVisibility"]:checked')?.value || "private";

    pendingPayload = {
      senderName: trimmedName,
      senderPhone: phoneInput.value.trim(),
      category: categorySelect.value,
      prayerLocation: selectedLocation,
      visibility: selectedVisibility,
      doaContent: contentInput.value.trim()
    };

    if (confirmSubmitMessage) {
      confirmSubmitMessage.innerHTML =
        selectedVisibility === "public"
          ? "Adakah anda pasti ingin menghantar doa terbuka ini? Pembaca di Tanah Suci boleh terus membuka dan membacakan doa ini <strong>tanpa memerlukan Secret Key</strong>."
          : "Adakah anda pasti ingin menghantar dan menyimpan doa ini? Anda akan menerima satu <strong>Secret Key</strong> unik selepas pengesahan.";
    }
    if (summaryEl) {
      const modLabel = selectedVisibility === "public" ? "Terbuka" : "Private";
      summaryEl.textContent = `Lokasi: ${selectedLocation} • Mod: ${modLabel} • Kategori: ${pendingPayload.category} • Panjang doa: ${pendingPayload.doaContent.length} aksara`;
    }
    if (confirmModal) {
      confirmModal.show();
    }
  });

  confirmBtn?.addEventListener("click", async () => {
    if (!pendingPayload) {
      return;
    }
    const originalText = confirmBtn.textContent;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Menyimpan...";
    try {
      const result = await submitDoa(pendingPayload);
      confirmModal?.hide();
      form.reset();
      updateCharCount();
      secretKeyDisplay.textContent = result.secretKey || "";

      if (shareCountdownTimer) {
        clearInterval(shareCountdownTimer);
        shareCountdownTimer = null;
      }
      lastSubmissionShareInfo = {
        secretKey: result.secretKey || "",
        prayerLocation: result.prayerLocation || pendingPayload.prayerLocation || "Makkah",
        visibility: result.visibility || pendingPayload.visibility || "private"
      };
      configureSocialSharePanel(lastSubmissionShareInfo);

      if (lastSubmissionShareInfo.visibility === "public") {
        secretKeyDisplay?.classList.add("d-none");
        copyKeyBtn?.classList.add("d-none");
        privateKeyNotice?.classList.add("d-none");
        shareCountdownText?.classList.add("d-none");
        socialSharePanel?.classList.remove("d-none");
      } else {
        secretKeyDisplay?.classList.remove("d-none");
        copyKeyBtn?.classList.remove("d-none");
        privateKeyNotice?.classList.remove("d-none");
        shareCountdownText?.classList.add("d-none");
        socialSharePanel?.classList.add("d-none");
      }

      if (syncStatusEl) {
        syncStatusEl.textContent =
          lastSubmissionShareInfo.visibility === "public"
            ? `Doa anda untuk bacaan di ${lastSubmissionShareInfo.prayerLocation} telah disimpan. Anda boleh terus kongsi ke media sosial di bawah.`
            : `Doa anda untuk bacaan di ${lastSubmissionShareInfo.prayerLocation} telah disimpan. Sila salin dan simpan Secret Key ini sebelum berkongsi.`;
      }
      resultCard.classList.remove("d-none");
      resultCard.scrollIntoView({ behavior: "smooth", block: "center" });
      showToast("Doa berjaya dihantar dan disimpan!", "success");
      pendingPayload = null;
    } catch (err) {
      confirmModal?.hide();
      showToast(err.message || "Gagal menyimpan doa.", "danger");
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalText;
    }
  });

  copyKeyBtn?.addEventListener("click", async () => {
    const keyText = secretKeyDisplay.textContent.trim();
    if (!keyText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(keyText);
      showToast("Secret Key berjaya disalin. Wajib simpan kunci ini!", "success");
    } catch {
      showToast("Sila salin Secret Key secara manual dan simpan dengan selamat.", "warning");
    }

    if (
      lastSubmissionShareInfo?.visibility === "private" &&
      socialSharePanel?.classList.contains("d-none") &&
      !shareCountdownTimer
    ) {
      let remaining = 5;
      if (shareCountdownText) {
        shareCountdownText.classList.remove("d-none");
        shareCountdownText.textContent = `Kunci disalin! Pilihan post ke media sosial akan dibuka dalam ${remaining} saat...`;
      }
      shareCountdownTimer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(shareCountdownTimer);
          shareCountdownTimer = null;
          shareCountdownText?.classList.add("d-none");
          socialSharePanel?.classList.remove("d-none");
        } else if (shareCountdownText) {
          shareCountdownText.textContent = `Kunci disalin! Pilihan post ke media sosial akan dibuka dalam ${remaining} saat...`;
        }
      }, 1000);
    }
  });

  copyShareTextBtn?.addEventListener("click", async () => {
    if (!lastSubmissionShareInfo) {
      return;
    }
    const { text } = buildShareText(lastSubmissionShareInfo);
    try {
      await navigator.clipboard.writeText(text);
      showToast("Teks pos media sosial berjaya disalin.", "success");
    } catch {
      showToast("Gagal menyalin teks pos secara automatik.", "warning");
    }
  });

  shareNativeBtn?.addEventListener("click", async () => {
    if (!lastSubmissionShareInfo || typeof navigator.share !== "function") {
      return;
    }
    const { text } = buildShareText(lastSubmissionShareInfo);
    try {
      await navigator.share({
        title: "Kirim Doa Boleh",
        text
      });
    } catch {
      // User cancelled native share sheet.
    }
  });
}

const HOLY_ZONES = {
  Makkah: { lat: 21.4225, lng: 39.8262 },
  Madinah: { lat: 24.4672, lng: 39.6112 }
};
const GEOFENCE_RADIUS_KM = 100;

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function matchHolyZone(lat, lng) {
  let best = null;
  for (const [zone, coords] of Object.entries(HOLY_ZONES)) {
    const distanceKm = haversineDistanceKm(lat, lng, coords.lat, coords.lng);
    if (distanceKm <= GEOFENCE_RADIUS_KM && (!best || distanceKm < best.distanceKm)) {
      best = { zone, distanceKm };
    }
  }
  return best;
}

function getReaderGpsStatus() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return Promise.resolve({
      ok: false,
      reason: "offline",
      coords: null,
      message: "Tiada sambungan internet. Sila aktifkan Data atau Wi-Fi untuk pengesahan lokasi Tanah Suci."
    });
  }
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return Promise.resolve({
      ok: false,
      reason: "unsupported",
      coords: null,
      message: "Pelayar tidak menyokong GPS. Menggunakan pengesahan rangkaian data jika berada di Arab Saudi."
    });
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const distanceMakkahKm =
          Math.round(haversineDistanceKm(lat, lng, HOLY_ZONES.Makkah.lat, HOLY_ZONES.Makkah.lng) * 10) /
          10;
        const distanceMadinahKm =
          Math.round(haversineDistanceKm(lat, lng, HOLY_ZONES.Madinah.lat, HOLY_ZONES.Madinah.lng) * 10) /
          10;
        const matched = matchHolyZone(lat, lng);
        if (matched) {
          resolve({
            ok: true,
            reason: "gps",
            coords: { lat, lng },
            distanceMakkahKm,
            distanceMadinahKm,
            detectedZone: matched.zone
          });
        } else {
          resolve({
            ok: false,
            reason: "outside",
            coords: { lat, lng },
            distanceMakkahKm,
            distanceMadinahKm,
            message: "Lokasi GPS anda dikesan di luar radius 100 km Tanah Suci (Makkah / Madinah)."
          });
        }
      },
      () => {
        resolve({
          ok: false,
          reason: "gps_unavailable",
          coords: null,
          distanceMakkahKm: null,
          distanceMadinahKm: null,
          message: "Isyarat GPS tidak dapat diakses atau ditolak. Sila aktifkan GPS dan sambungan Data/Wi-Fi untuk mengesahkan keberadaan di Tanah Suci."
        });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}

function initReadPage() {
  const container = document.getElementById("readDoaContainer");
  if (!container) {
    return;
  }

  const countLabel = document.getElementById("pendingCountLabel");
  const feedMetaLabel = document.getElementById("feedMetaLabel");
  const errorAlert = document.getElementById("readErrorAlert");
  const locationGateCard = document.getElementById("locationGateCard");
  const locationGateMessage = document.getElementById("locationGateMessage");
  const detectedLocationBox = document.getElementById("detectedLocationBox");
  const detectedGpsLine = document.getElementById("detectedGpsLine");
  const detectedIpLine = document.getElementById("detectedIpLine");
  const retryLocationBtn = document.getElementById("retryLocationBtn");
  const saudiZoneChoiceCard = document.getElementById("saudiZoneChoiceCard");
  const saudiDetectedGpsLine = document.getElementById("saudiDetectedGpsLine");
  const saudiDetectedIpLine = document.getElementById("saudiDetectedIpLine");
  const chooseMakkahBtn = document.getElementById("chooseMakkahBtn");
  const chooseMadinahBtn = document.getElementById("chooseMadinahBtn");
  const choosePublicAllZonesBtn = document.getElementById("choosePublicAllZonesBtn");
  const zoneFilterBar = document.getElementById("zoneFilterBar");
  const zoneStatusBadge = document.getElementById("zoneStatusBadge");
  const readerZoneSelect = document.getElementById("readerZoneSelect");
  const visibilityFilterGroup = document.getElementById("visibilityFilterGroup");
  const publicCountBadge = document.getElementById("publicCountBadge");
  const quickPublicDoaBtn = document.getElementById("quickPublicDoaBtn");
  const refreshBtn = document.getElementById("refreshPendingBtn");
  const emptyState = document.getElementById("noPendingDoaCard");
  const emptyStateTitle = document.getElementById("emptyStateTitle");
  const emptyStateDesc = document.getElementById("emptyStateDesc");
  const emptyShowPublicBtn = document.getElementById("emptyShowPublicBtn");
  const emptyShowAllBtn = document.getElementById("emptyShowAllBtn");
  const pendingListSection = document.getElementById("pendingDoaListSection");
  const pendingListEl = document.getElementById("pendingDoaList");
  const pendingCard = document.getElementById("pendingDoaCard");
  const unlockForm = document.getElementById("unlockDoaForm");
  const secretKeyInput = document.getElementById("unlockSecretKey");
  const unlockedModalEl = document.getElementById("unlockedDoaModal");
  const unlockedStatusBadge = document.getElementById("unlockedStatusBadge");
  const unlockedSender = document.getElementById("unlockedSenderName");
  const unlockedCategory = document.getElementById("unlockedCategory");
  const unlockedContent = document.getElementById("unlockedDoaContent");
  const completeBtn = document.getElementById("markCompletedBtn");
  const closeUnlockedModalBtn = document.getElementById("closeUnlockedModalBtn");

  function getUnlockedModal() {
    if (!unlockedModalEl || !window.bootstrap?.Modal) {
      return null;
    }
    return window.bootstrap.Modal.getOrCreateInstance(unlockedModalEl);
  }

  const initialParams = new URLSearchParams(window.location.search);
  const paramVisibility = (initialParams.get("visibility") || "").trim().toLowerCase();
  const paramLocation = (initialParams.get("location") || "").trim();

  let pendingItems = [];
  let activeDoaId = null;
  let activeSecretKey = null;
  let activeDoaVisibility = "private";
  let activeCoords = null;
  let selectedZoneOverride = paramLocation;
  let selectedVisibility =
    paramVisibility === "public" || paramVisibility === "private" ? paramVisibility : "all";

  function syncVisibilityControls() {
    if (visibilityFilterGroup) {
      visibilityFilterGroup.querySelectorAll("[data-visibility]").forEach((btn) => {
        const isActive = btn.getAttribute("data-visibility") === selectedVisibility;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
    }
    if (quickPublicDoaBtn) {
      const isPublicActive = selectedVisibility === "public";
      quickPublicDoaBtn.classList.toggle("btn-krd-secondary", isPublicActive);
      quickPublicDoaBtn.classList.toggle("btn-krd-primary", !isPublicActive);
      quickPublicDoaBtn.setAttribute("aria-pressed", isPublicActive ? "true" : "false");
      quickPublicDoaBtn.innerHTML = isPublicActive
        ? '<i class="bi bi-list-ul me-1"></i> Semua Doa'
        : '<i class="bi bi-globe2 me-1"></i> Doa Public';
    }
  }

  function showUnlockedModal(unlocked, { isPublic = false } = {}) {
    activeDoaId = unlocked.id;
    activeDoaVisibility = unlocked.visibility || (isPublic ? "public" : "private");
    highlightActiveQueueItem();
    if (unlockedStatusBadge) {
      unlockedStatusBadge.textContent =
        activeDoaVisibility === "public" ? "Doa Public" : "Telah Diizinkan";
    }
    unlockedSender.textContent = unlocked.sender_name;
    unlockedCategory.textContent = unlocked.category;
    unlockedContent.textContent = unlocked.doa_content;
    if (completeBtn) {
      completeBtn.classList.remove("d-none");
      completeBtn.disabled = false;
    }
    closeUnlockedModalBtn?.classList.add("d-none");
    getUnlockedModal()?.show();
  }

  function highlightActiveQueueItem() {
    if (!pendingListEl) {
      return;
    }
    const cards = pendingListEl.querySelectorAll("[data-doa-id]");
    cards.forEach((card) => {
      const isSelected = card.getAttribute("data-doa-id") === activeDoaId;
      card.classList.toggle("active", isSelected);
      card.setAttribute("aria-current", isSelected ? "true" : "false");
    });
  }

  function selectPendingDoa(pending, { focusInput = false } = {}) {
    if (!pending) {
      return;
    }

    activeDoaId = pending.id;
    const needsKey = pending.visibility !== "public" || pending.can_open_without_key === false;
    if (needsKey || focusInput) {
      pendingCard?.classList.remove("d-none");
    }
    highlightActiveQueueItem();

    if (focusInput) {
      secretKeyInput?.focus({ preventScroll: true });
    }
  }

  function createQueueItemElement(item, index) {
    const visNorm = String(item.visibility || "").trim().toLowerCase();
    const isPublic = visNorm === "public" || visNorm === "terbuka";
    const canOpenWithoutKey = isPublic && item.can_open_without_key !== false;
    const card = document.createElement("article");
    card.className = "doa-queue-item";
    card.setAttribute("data-doa-id", item.id);
    card.tabIndex = 0;

    const topRow = document.createElement("div");
    topRow.className = "d-flex justify-content-between align-items-center gap-2 mb-1";

    const refEl = document.createElement("span");
    refEl.className = "badge text-bg-dark";
    refEl.textContent = `#${index + 1} • ${item.id.slice(0, 8).toUpperCase()}`;

    const badgesWrap = document.createElement("div");
    badgesWrap.className = "d-flex align-items-center gap-1 flex-wrap";

    const visEl = document.createElement("span");
    visEl.className = isPublic
      ? "badge rounded-pill text-bg-success"
      : "badge rounded-pill text-bg-secondary";
    const visIcon = document.createElement("i");
    visIcon.className = isPublic ? "bi bi-globe2 me-1" : "bi bi-lock-fill me-1";
    visEl.append(visIcon, document.createTextNode(isPublic ? "Public" : "Private"));
    badgesWrap.append(visEl);

    if (isPublic && !canOpenWithoutKey) {
      const legacyKeyEl = document.createElement("span");
      legacyKeyEl.className = "badge rounded-pill text-bg-warning";
      legacyKeyEl.textContent = "Perlu Key";
      badgesWrap.append(legacyKeyEl);
    }

    if (item.status === "authorized") {
      const statusEl = document.createElement("span");
      statusEl.className = "badge rounded-pill text-bg-warning";
      statusEl.textContent = "Belum Selesai";
      badgesWrap.append(statusEl);
    }

    if (item.prayer_location) {
      const locEl = document.createElement("span");
      locEl.className = "badge rounded-pill text-bg-light border";
      locEl.textContent = item.prayer_location;
      badgesWrap.append(locEl);
    }

    const catEl = document.createElement("span");
    catEl.className = "badge rounded-pill text-bg-light border";
    catEl.textContent = item.category;
    badgesWrap.append(catEl);

    topRow.append(refEl, badgesWrap);

    const metaRow = document.createElement("div");
    metaRow.className = "d-flex align-items-center small text-muted mb-2";

    const timeIcon = document.createElement("i");
    timeIcon.className = "bi bi-clock me-1";
    const timeEl = document.createElement("span");
    timeEl.textContent = formatDoaTimestamp(item.created_at) || "-";

    metaRow.append(timeIcon, timeEl);

    const actionsRow = document.createElement("div");
    actionsRow.className = "d-flex";

    if (canOpenWithoutKey) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className =
        "btn btn-sm btn-krd-primary btn-doa-action w-100 d-flex align-items-center justify-content-center gap-1";
      openBtn.setAttribute("aria-label", "Buka doa public tanpa key");
      const openIcon = document.createElement("i");
      openIcon.className = "bi bi-envelope-open";
      const openLabel = document.createElement("span");
      openLabel.textContent = "Buka";
      openBtn.append(openIcon, openLabel);

      openBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        selectPendingDoa(item);
        const origHtml = openBtn.innerHTML;
        openBtn.disabled = true;
        openBtn.textContent = "Membuka...";
        try {
          const unlocked = await openPublicDoa(item, activeCoords);
          activeSecretKey = null;
          showUnlockedModal(unlocked, { isPublic: true });
          showToast("Doa public berjaya dibuka. Semoga Allah memakbulkan doa ini.", "success");
        } catch (err) {
          if (err.status === 400 && /Secret Key/i.test(err.message || "")) {
            selectPendingDoa(item, { focusInput: true });
            showToast(err.message, "warning");
          } else {
            showToast(err.message || "Gagal membuka doa public.", "danger");
          }
        } finally {
          openBtn.disabled = false;
          openBtn.innerHTML = origHtml;
        }
      });

      actionsRow.append(openBtn);
    } else {
      const waLink = document.createElement("a");
      waLink.href = item.whatsapp_url;
      waLink.target = "_blank";
      waLink.rel = "noopener noreferrer";
      waLink.className =
        "btn btn-sm btn-krd-secondary btn-doa-action w-100 d-flex align-items-center justify-content-center gap-1";
      const waIcon = document.createElement("i");
      waIcon.className = "bi bi-whatsapp";
      const waLabel = document.createElement("span");
      waLabel.textContent = "Mohon Key (WhatsApp)";
      waLink.append(waIcon, waLabel);
      waLink.addEventListener("click", (event) => {
        event.stopPropagation();
        selectPendingDoa(item, { focusInput: isPublic && !canOpenWithoutKey });
      });

      actionsRow.append(waLink);
    }

    card.append(topRow, metaRow, actionsRow);

    card.addEventListener("click", () => selectPendingDoa(item));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectPendingDoa(item);
      }
    });

    return card;
  }

  function renderPendingList() {
    if (!pendingListEl) {
      return;
    }
    pendingListEl.innerHTML = "";
    pendingItems.forEach((item, index) => {
      pendingListEl.appendChild(createQueueItemElement(item, index));
    });
  }

  function formatGpsSummary(gps, serverGpsInfo = null) {
    if (gps?.coords && Number.isFinite(gps.coords.lat) && Number.isFinite(gps.coords.lng)) {
      const latStr = gps.coords.lat.toFixed(4);
      const lngStr = gps.coords.lng.toFixed(4);
      const distMakkah = gps.distanceMakkahKm ?? serverGpsInfo?.distance_makkah_km;
      const distMadinah = gps.distanceMadinahKm ?? serverGpsInfo?.distance_madinah_km;
      const distPart =
        Number.isFinite(distMakkah) && Number.isFinite(distMadinah)
          ? ` (${distMakkah} km dari Masjidil Haram / ${distMadinah} km dari Masjid Nabawi)`
          : "";
      return `Lokasi GPS: ${latStr}, ${lngStr}${distPart}`;
    }
    return "Lokasi GPS: Tidak tersedia atau akses GPS ditolak pada pelayar.";
  }

  function formatIpSummary(ipInfo) {
    if (!ipInfo) {
      return "Lokasi IP: Tidak dapat dikesan.";
    }
    if (ipInfo.ip_label) {
      return `Lokasi IP: ${ipInfo.ip_label}`;
    }
    if (ipInfo.label) {
      return `Lokasi IP: ${ipInfo.label}`;
    }
    const parts = [ipInfo.city, ipInfo.country || ipInfo.cf_country, ipInfo.ip].filter(Boolean);
    return parts.length ? `Lokasi IP: ${parts.join(" • ")}` : "Lokasi IP: Tidak dapat dikesan.";
  }

  function showLocationGate(message, gps = null, locationInfo = null) {
    pendingItems = [];
    activeDoaId = null;
    pendingListSection?.classList.add("d-none");
    pendingCard?.classList.add("d-none");
    emptyState?.classList.add("d-none");
    zoneFilterBar?.classList.add("d-none");
    saudiZoneChoiceCard?.classList.add("d-none");
    locationGateCard?.classList.remove("d-none");
    if (locationGateMessage && message) {
      locationGateMessage.textContent = message;
    }
    if (detectedLocationBox && detectedGpsLine && detectedIpLine) {
      detectedGpsLine.textContent = formatGpsSummary(gps, locationInfo?.gps_info || null);
      detectedIpLine.textContent = formatIpSummary(locationInfo);
      detectedLocationBox.classList.remove("d-none");
    }
    if (countLabel) {
      countLabel.textContent = "Pengesahan lokasi Tanah Suci diperlukan";
    }
    if (feedMetaLabel) {
      feedMetaLabel.textContent = "";
    }
  }

  function showSaudiZoneChoice(gps, verification) {
    pendingItems = [];
    activeDoaId = null;
    pendingListSection?.classList.add("d-none");
    pendingCard?.classList.add("d-none");
    emptyState?.classList.add("d-none");
    zoneFilterBar?.classList.add("d-none");
    locationGateCard?.classList.add("d-none");
    saudiZoneChoiceCard?.classList.remove("d-none");
    if (saudiDetectedGpsLine) {
      saudiDetectedGpsLine.textContent = formatGpsSummary(gps, verification?.gps_info || null);
    }
    if (saudiDetectedIpLine) {
      saudiDetectedIpLine.textContent = formatIpSummary(verification?.ip_info || { label: "Arab Saudi (SA)" });
    }
    if (countLabel) {
      countLabel.textContent = "IP Arab Saudi dikesan — sila pilih Makkah atau Madinah";
    }
    if (feedMetaLabel) {
      feedMetaLabel.textContent = "";
    }
  }

  async function loadPending() {
    syncVisibilityControls();
    getUnlockedModal()?.hide();
    errorAlert?.classList.add("d-none");
    locationGateCard?.classList.add("d-none");
    saudiZoneChoiceCard?.classList.add("d-none");
    activeSecretKey = null;
    activeDoaVisibility = "private";
    if (countLabel) {
      countLabel.textContent = "Mengesahkan lokasi Tanah Suci...";
    }

    const gps = await getReaderGpsStatus();
    if (gps.reason === "offline") {
      activeCoords = null;
      showLocationGate(gps.message, gps, null);
      return;
    }

    activeCoords = gps.coords || null;
    let requestedZone = selectedZoneOverride || (gps.ok ? gps.detectedZone : "");
    if (!requestedZone && selectedVisibility === "public") {
      requestedZone = "all";
    }

    try {
      const feed = await fetchPendingDoaFeed({
        location: requestedZone,
        visibility: selectedVisibility,
        lat: activeCoords?.lat ?? null,
        lng: activeCoords?.lng ?? null
      });

      if (feed.location_verification?.requires_zone_selection && !requestedZone) {
        showSaudiZoneChoice(gps, feed.location_verification);
        return;
      }

      pendingItems = feed.items;

      const verificationMode = feed.location_verification?.mode || "gps";
      const resolvedZone = feed.prayer_location || requestedZone || "Makkah";
      const zoneDisplayLabel = resolvedZone === "all" ? "Semua Lokasi" : resolvedZone;
      const publicCount = Number(feed.public_pending_count || 0);

      if (publicCountBadge) {
        publicCountBadge.textContent = String(publicCount);
        publicCountBadge.classList.toggle("d-none", publicCount === 0);
      }

      if (zoneFilterBar) {
        zoneFilterBar.classList.remove("d-none");
      }
      if (readerZoneSelect) {
        readerZoneSelect.disabled = false;
        readerZoneSelect.value = resolvedZone;
      }
      if (zoneStatusBadge) {
        if (verificationMode === "gps") {
          const dist = feed.location_verification?.distance_km;
          const gpsZone = feed.location_verification?.detected_zone || resolvedZone;
          zoneStatusBadge.textContent = Number.isFinite(dist)
            ? `GPS Disahkan (${gpsZone} • ${dist} km)`
            : `GPS Disahkan (${gpsZone})`;
        } else if (verificationMode === "geoip_sa") {
          const ipLabel = feed.location_verification?.ip_info?.city || "Arab Saudi";
          zoneStatusBadge.textContent = `IP ${ipLabel} • Zon:`;
        } else {
          zoneStatusBadge.textContent = "Zon Bacaan:";
        }
      }

      if (feedMetaLabel) {
        feedMetaLabel.textContent = feed.generated_at
          ? `Dikemas kini: ${formatDoaTimestamp(feed.generated_at)}`
          : "";
      }

      if (pendingItems.length === 0) {
        activeDoaId = null;
        if (countLabel) {
          countLabel.textContent =
            selectedVisibility === "public"
              ? `Tiada doa public menunggu (${zoneDisplayLabel})`
              : selectedVisibility === "private"
                ? `Tiada doa private menunggu (${zoneDisplayLabel})`
                : `Tiada doa menunggu untuk zon ${zoneDisplayLabel}`;
        }
        if (emptyStateTitle && emptyStateDesc) {
          if (selectedVisibility === "public") {
            emptyStateTitle.textContent = "Tiada Doa Public Menunggu Buat Masa Ini";
            emptyStateDesc.textContent =
              "Tiada doa berstatus Terbuka (Public) dalam zon ini. Anda boleh semak semua doa atau cuba tukar ke Semua Lokasi.";
          } else if (selectedVisibility === "private") {
            emptyStateTitle.textContent = "Tiada Doa Private Menunggu Buat Masa Ini";
            emptyStateDesc.textContent =
              "Tiada doa berstatus Private dalam zon ini buat masa ini.";
          } else {
            emptyStateTitle.textContent = "Tiada Doa Menunggu Buat Masa Ini";
            emptyStateDesc.textContent =
              "Tiada doa berstatus menunggu dalam rekod semasa buat masa ini. Anda boleh menghantar doa baharu di halaman Kirim Doa.";
          }
        }
        emptyShowPublicBtn?.classList.toggle(
          "d-none",
          selectedVisibility === "public" || publicCount === 0
        );
        emptyShowAllBtn?.classList.toggle("d-none", selectedVisibility === "all");
        pendingListSection?.classList.add("d-none");
        pendingCard?.classList.toggle("d-none", selectedVisibility === "public");
        emptyState.classList.remove("d-none");
        return;
      }

      if (countLabel) {
        const typeLabel =
          selectedVisibility === "public"
            ? "doa public"
            : selectedVisibility === "private"
              ? "doa private"
              : "doa menunggu";
        countLabel.textContent = `Menunjukkan ${pendingItems.length} daripada ${feed.total_pending} ${typeLabel} (${zoneDisplayLabel})`;
      }
      const shouldShowKeyPanel =
        selectedVisibility !== "public" ||
        pendingItems.some((item) => item.visibility !== "public" || item.can_open_without_key === false);
      emptyState.classList.add("d-none");
      pendingCard?.classList.toggle("d-none", !shouldShowKeyPanel);
      pendingListSection?.classList.remove("d-none");
      renderPendingList();

      if (!pendingItems.some((item) => item.id === activeDoaId)) {
        activeDoaId = null;
      }
      highlightActiveQueueItem();
    } catch (err) {
      if (err.status === 403) {
        showLocationGate(
          err.message ||
            gps.message ||
            "Akses terhad kepada pembaca di Tanah Suci (Makkah / Madinah) atau IP Arab Saudi sahaja.",
          gps,
          err.locationInfo || null
        );
        return;
      }
      pendingItems = [];
      activeDoaId = null;
      pendingListSection?.classList.add("d-none");
      pendingCard?.classList.add("d-none");
      zoneFilterBar?.classList.add("d-none");
      saudiZoneChoiceCard?.classList.add("d-none");
      emptyState.classList.add("d-none");
      if (countLabel) {
        countLabel.textContent = "Gagal memuatkan data";
      }
      if (errorAlert) {
        errorAlert.textContent = err.message || "Gagal memuatkan senarai doa daripada pelayan.";
        errorAlert.classList.remove("d-none");
      }
    }
  }

  refreshBtn?.addEventListener("click", loadPending);
  retryLocationBtn?.addEventListener("click", loadPending);
  chooseMakkahBtn?.addEventListener("click", () => {
    selectedZoneOverride = "Makkah";
    loadPending();
  });
  chooseMadinahBtn?.addEventListener("click", () => {
    selectedZoneOverride = "Madinah";
    loadPending();
  });
  choosePublicAllZonesBtn?.addEventListener("click", () => {
    selectedVisibility = "public";
    selectedZoneOverride = "all";
    loadPending();
  });
  readerZoneSelect?.addEventListener("change", () => {
    selectedZoneOverride = readerZoneSelect.value || "Makkah";
    loadPending();
  });
  quickPublicDoaBtn?.addEventListener("click", () => {
    selectedVisibility = selectedVisibility === "public" ? "all" : "public";
    loadPending();
  });
  visibilityFilterGroup?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-visibility]");
    if (!btn) {
      return;
    }
    const nextVis = btn.getAttribute("data-visibility") || "all";
    if (nextVis !== selectedVisibility) {
      selectedVisibility = nextVis;
      loadPending();
    }
  });
  emptyShowPublicBtn?.addEventListener("click", () => {
    selectedVisibility = "public";
    loadPending();
  });
  emptyShowAllBtn?.addEventListener("click", () => {
    selectedVisibility = "all";
    loadPending();
  });

  unlockForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const enteredKey = secretKeyInput.value.trim();
      const unlocked = await unlockDoaByKey(pendingItems, enteredKey, activeCoords);
      activeSecretKey = enteredKey;
      showUnlockedModal(unlocked, { isPublic: unlocked.visibility === "public" });
      showToast("Doa berjaya dinyahsulit. Semoga Allah memakbulkan doa ini.", "success");
    } catch (err) {
      showToast(err.message || "Secret Key tidak sah.", "danger");
    }
  });

  completeBtn?.addEventListener("click", async () => {
    if (!activeDoaId || (!activeSecretKey && activeDoaVisibility !== "public")) {
      return;
    }
    const originalHtml = completeBtn.innerHTML;
    completeBtn.disabled = true;
    completeBtn.textContent = "Mengemas kini...";
    try {
      await completeDoa(activeDoaId, activeSecretKey || "");
      secretKeyInput.value = "";
      activeSecretKey = null;
      completeBtn.classList.add("d-none");
      closeUnlockedModalBtn?.classList.remove("d-none");
      showToast("Alhamdulillah, doa telah ditanda selesai dibaca.", "success");
    } catch (err) {
      showToast(err.message || "Gagal menanda doa selesai.", "danger");
    } finally {
      completeBtn.disabled = false;
      completeBtn.innerHTML = originalHtml;
    }
  });

  closeUnlockedModalBtn?.addEventListener("click", async () => {
    getUnlockedModal()?.hide();
    await loadPending();
  });

  loadPending();
}

function initAmalanPage() {
  const listEl = document.getElementById("amalanList");
  const filterEl = document.getElementById("amalanCategoryFilter");
  if (!listEl || !filterEl) {
    return;
  }

  const categories = ["Semua", ...new Set(AMALAN_HARIAN.map((item) => item.category))];
  categories.forEach((cat) => {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = cat;
    filterEl.appendChild(opt);
  });

  const counts = {};

  function render(selectedCat) {
    listEl.innerHTML = "";
    const filtered =
      selectedCat === "Semua"
        ? AMALAN_HARIAN
        : AMALAN_HARIAN.filter((item) => item.category === selectedCat);

    filtered.forEach((item) => {
      if (typeof counts[item.id] !== "number") {
        counts[item.id] = 0;
      }
      const card = document.createElement("article");
      card.className = "krd-card";
      card.innerHTML = `
        <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
          <h2 class="h6 fw-bold mb-0">${item.title}</h2>
          <span class="badge rounded-pill text-bg-light border">${item.category}</span>
        </div>
        <p class="arabic-text my-3" lang="ar" dir="rtl">${item.arabic}</p>
        <p class="small fst-italic text-secondary mb-2">${item.transliteration}</p>
        <p class="small mb-3">${item.translation}</p>
        <div class="d-flex align-items-center justify-content-between pt-2 border-top">
          <span class="small text-muted">Cadangan ulangan: ${item.target}x</span>
          <div class="d-flex align-items-center gap-2">
            <button type="button" class="btn btn-sm btn-outline-secondary counter-btn" data-reset="${item.id}" aria-label="Set semula pembilang">
              <i class="bi bi-arrow-counterclockwise"></i>
            </button>
            <button type="button" class="btn btn-sm btn-krd-primary counter-btn px-3" data-inc="${item.id}">
              <span data-count="${item.id}">${counts[item.id]}</span> / ${item.target}
            </button>
          </div>
        </div>
      `;
      listEl.appendChild(card);
    });
  }

  listEl.addEventListener("click", (event) => {
    const incBtn = event.target.closest("[data-inc]");
    if (incBtn) {
      const id = Number(incBtn.getAttribute("data-inc"));
      counts[id] = (counts[id] || 0) + 1;
      const item = AMALAN_HARIAN.find((a) => a.id === id);
      const countSpan = listEl.querySelector(`[data-count="${id}"]`);
      if (countSpan) {
        countSpan.textContent = String(counts[id]);
      }
      if (item && counts[id] === item.target) {
        showToast(`Alhamdulillah, lengkap ${item.target}x ${item.title}.`, "success");
      }
      return;
    }

    const resetBtn = event.target.closest("[data-reset]");
    if (resetBtn) {
      const id = Number(resetBtn.getAttribute("data-reset"));
      counts[id] = 0;
      const countSpan = listEl.querySelector(`[data-count="${id}"]`);
      if (countSpan) {
        countSpan.textContent = "0";
      }
    }
  });

  filterEl.addEventListener("change", () => render(filterEl.value));
  render("Semua");
}

function initHomePage() {
  const pendingEl = document.getElementById("homePendingCount");
  const completedEl = document.getElementById("homeCompletedCount");
  const submittedEl = document.getElementById("homeSubmittedCount");
  if (!pendingEl && !completedEl && !submittedEl) {
    return;
  }

  fetchDoaStats()
    .then((stats) => {
      if (pendingEl) {
        pendingEl.textContent = String(stats?.pending_count ?? 0);
      }
      if (completedEl) {
        completedEl.textContent = String(stats?.completed_count ?? 0);
      }
      if (submittedEl) {
        submittedEl.textContent = String(stats?.total_submitted ?? 0);
      }
    })
    .catch(() => {
      if (pendingEl) {
        pendingEl.textContent = "-";
      }
      if (completedEl) {
        completedEl.textContent = "-";
      }
      if (submittedEl) {
        submittedEl.textContent = "-";
      }
    });
}

document.addEventListener("DOMContentLoaded", () => {
  registerServiceWorker();
  initHomePage();
  initSubmitPage();
  initReadPage();
  initAmalanPage();
});
