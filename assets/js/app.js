import { AMALAN_HARIAN, DOA_CATEGORIES, DOA_TEMPLATES } from "./templates.js";
import {
  checkApiHealth,
  completeDoa,
  fetchDoaStats,
  fetchPendingDoaFeed,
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
  const confirmBtn = document.getElementById("confirmSubmitBtn");
  const summaryEl = document.getElementById("confirmSummary");
  const resultCard = document.getElementById("secretKeyResultCard");
  const syncStatusEl = document.getElementById("submitSyncStatus");
  const secretKeyDisplay = document.getElementById("generatedSecretKey");
  const copyKeyBtn = document.getElementById("copySecretKeyBtn");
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
  const confirmModal = confirmModalEl ? new window.bootstrap.Modal(confirmModalEl) : null;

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

    pendingPayload = {
      senderName: trimmedName,
      senderPhone: phoneInput.value.trim(),
      category: categorySelect.value,
      doaContent: contentInput.value.trim()
    };

    if (summaryEl) {
      summaryEl.textContent = `Kategori: ${pendingPayload.category} • Panjang doa: ${pendingPayload.doaContent.length} aksara`;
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
      secretKeyDisplay.textContent = result.secretKey;
      if (syncStatusEl) {
        syncStatusEl.textContent =
          "Doa anda telah disimpan dan kini boleh dilihat oleh pembaca di halaman Baca Doa. Simpan Secret Key ini dan berikan hanya kepada pembaca sah.";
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
      showToast("Secret Key berjaya disalin.", "success");
    } catch {
      showToast("Sila salin Secret Key secara manual.", "warning");
    }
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
  const refreshBtn = document.getElementById("refreshPendingBtn");
  const emptyState = document.getElementById("noPendingDoaCard");
  const pendingListSection = document.getElementById("pendingDoaListSection");
  const pendingListEl = document.getElementById("pendingDoaList");
  const pendingCard = document.getElementById("pendingDoaCard");
  const unlockForm = document.getElementById("unlockDoaForm");
  const secretKeyInput = document.getElementById("unlockSecretKey");
  const unlockedModalEl = document.getElementById("unlockedDoaModal");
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

  let pendingItems = [];
  let activeDoaId = null;
  let activeSecretKey = null;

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
    pendingCard?.classList.remove("d-none");
    highlightActiveQueueItem();

    if (focusInput) {
      secretKeyInput?.focus({ preventScroll: true });
    }
  }

  function createQueueItemElement(item, index) {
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

    if (item.status === "authorized") {
      const statusEl = document.createElement("span");
      statusEl.className = "badge rounded-pill text-bg-warning";
      statusEl.textContent = "Belum Selesai";
      badgesWrap.append(statusEl);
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
      selectPendingDoa(item);
    });

    actionsRow.append(waLink);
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

  async function loadPending() {
    getUnlockedModal()?.hide();
    errorAlert?.classList.add("d-none");
    activeSecretKey = null;
    if (countLabel) {
      countLabel.textContent = "Memuatkan senarai doa...";
    }

    try {
      const feed = await fetchPendingDoaFeed();
      pendingItems = feed.items;

      if (feedMetaLabel) {
        feedMetaLabel.textContent = feed.generated_at
          ? `Dikemas kini: ${formatDoaTimestamp(feed.generated_at)}`
          : "";
      }

      if (pendingItems.length === 0) {
        activeDoaId = null;
        if (countLabel) {
          countLabel.textContent = "Tiada doa menunggu";
        }
        pendingListSection?.classList.add("d-none");
        pendingCard?.classList.remove("d-none");
        emptyState.classList.remove("d-none");
        return;
      }

      if (countLabel) {
        countLabel.textContent = `Menunjukkan ${pendingItems.length} daripada ${feed.total_pending} doa menunggu`;
      }
      emptyState.classList.add("d-none");
      pendingCard?.classList.remove("d-none");
      pendingListSection?.classList.remove("d-none");
      renderPendingList();

      if (!pendingItems.some((item) => item.id === activeDoaId)) {
        activeDoaId = null;
      }
      highlightActiveQueueItem();
    } catch (err) {
      pendingItems = [];
      activeDoaId = null;
      pendingListSection?.classList.add("d-none");
      pendingCard?.classList.add("d-none");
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

  unlockForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const enteredKey = secretKeyInput.value.trim();
      const unlocked = await unlockDoaByKey(pendingItems, enteredKey);
      activeDoaId = unlocked.id;
      activeSecretKey = enteredKey;
      highlightActiveQueueItem();
      unlockedSender.textContent = unlocked.sender_name;
      unlockedCategory.textContent = unlocked.category;
      unlockedContent.textContent = unlocked.doa_content;
      if (completeBtn) {
        completeBtn.classList.remove("d-none");
        completeBtn.disabled = false;
      }
      closeUnlockedModalBtn?.classList.add("d-none");
      getUnlockedModal()?.show();
      showToast("Doa berjaya dinyahsulit. Semoga Allah memakbulkan doa ini.", "success");
    } catch (err) {
      showToast(err.message || "Secret Key tidak sah.", "danger");
    }
  });

  completeBtn?.addEventListener("click", async () => {
    if (!activeDoaId || !activeSecretKey) {
      return;
    }
    const originalHtml = completeBtn.innerHTML;
    completeBtn.disabled = true;
    completeBtn.textContent = "Mengemas kini...";
    try {
      await completeDoa(activeDoaId, activeSecretKey);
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
