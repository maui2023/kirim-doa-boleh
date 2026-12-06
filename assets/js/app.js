import { AMALAN_HARIAN, DOA_CATEGORIES, DOA_TEMPLATES } from "./templates.js";
import {
  ConfigurationError,
  clearConnectionSettings,
  completeDoa,
  fetchPendingDoaFeed,
  getActiveWriteTransport,
  getConnectionSettings,
  getGithubRepoUrls,
  saveConnectionSettings,
  submitDoa,
  unlockPendingDoa,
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

function initConnectionSettingsModal(onChange) {
  const modalEl = document.getElementById("connectionSettingsModal");
  const relayInput = document.getElementById("settingRelayUrl");
  const tokenInput = document.getElementById("settingGithubToken");
  const saveBtn = document.getElementById("saveConnectionSettingsBtn");
  const clearBtn = document.getElementById("clearConnectionSettingsBtn");
  if (!modalEl || !relayInput || !tokenInput) {
    return null;
  }

  const modal = window.bootstrap ? new window.bootstrap.Modal(modalEl) : null;

  const populateFields = () => {
    const settings = getConnectionSettings();
    relayInput.value = settings.relayUrl || "";
    tokenInput.value = settings.githubToken || "";
  };

  modalEl.addEventListener("show.bs.modal", populateFields);
  populateFields();

  saveBtn?.addEventListener("click", async () => {
    saveConnectionSettings({
      relayUrl: relayInput.value,
      githubToken: tokenInput.value
    });
    modal?.hide();
    showToast("Tetapan sambungan disimpan dalam pelayar anda.", "success");
    if (onChange) {
      await onChange();
    }
  });

  clearBtn?.addEventListener("click", async () => {
    clearConnectionSettings();
    populateFields();
    modal?.hide();
    showToast("Tetapan sambungan telah dipadam.", "warning");
    if (onChange) {
      await onChange();
    }
  });

  return modal;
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
  const statusTextEl = document.getElementById("connectionStatusText");
  const manualNoticeEl = document.getElementById("manualWorkflowNotice");
  const manualLinkEl = document.getElementById("manualSubmitWorkflowLink");

  if (manualLinkEl) {
    manualLinkEl.href = getGithubRepoUrls().submitWorkflowUrl;
  }

  async function refreshConnectionBanner() {
    const transport = await getActiveWriteTransport();
    if (!statusTextEl || !manualNoticeEl) {
      return;
    }
    if (transport === "local-api") {
      statusTextEl.textContent =
        "Disambungkan ke pelayan tempatan (SQLite3 tersulit doa.db.enc). Data disimpan secara langsung.";
      manualNoticeEl.classList.add("d-none");
    } else if (transport === "relay") {
      statusTextEl.textContent =
        "Disambungkan ke Relay GitHub Actions. Doa disimpan ke doa.db.enc dan dipaparkan kepada pengguna lain.";
      manualNoticeEl.classList.add("d-none");
    } else if (transport === "github-token") {
      statusTextEl.textContent =
        "Disambungkan terus ke GitHub Actions melalui token pelayar anda. Doa disimpan ke doa.db.enc.";
      manualNoticeEl.classList.add("d-none");
    } else {
      statusTextEl.textContent =
        "Tiada Relay URL atau Token GitHub aktif pada pelayar ini.";
      manualNoticeEl.classList.remove("d-none");
    }
  }

  const connectionModal = initConnectionSettingsModal(refreshConnectionBanner);
  refreshConnectionBanner();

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

  templateSelect.addEventListener("change", () => {
    const selected = DOA_TEMPLATES.find((t) => String(t.id) === templateSelect.value);
    if (selected) {
      contentInput.value = selected.content;
      categorySelect.value = selected.category;
      updateCharCount();
    }
  });

  let pendingPayload = null;
  const confirmModal = confirmModalEl ? new window.bootstrap.Modal(confirmModalEl) : null;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const phoneCheck = validateMalaysianPhone(phoneInput.value);
    if (!nameInput.value.trim()) {
      showToast("Sila masukkan nama pengirim.", "danger");
      nameInput.focus();
      return;
    }
    if (!phoneCheck.valid) {
      showToast(phoneCheck.error, "danger");
      phoneInput.focus();
      return;
    }
    if (!contentInput.value.trim()) {
      showToast("Sila masukkan kandungan doa.", "danger");
      contentInput.focus();
      return;
    }

    pendingPayload = {
      senderName: nameInput.value.trim(),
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
        syncStatusEl.textContent = result.syncedToFeed
          ? "Doa telah disimpan ke doa.db.enc dan kini boleh dilihat oleh pembaca di halaman Baca Doa. Simpan Secret Key ini dan berikan hanya kepada pembaca sah."
          : "Doa telah dihantar ke GitHub Actions untuk disimpan ke doa.db.enc (mengambil masa ~20-30 saat untuk muncul di halaman Baca Doa). Simpan Secret Key ini.";
      }
      resultCard.classList.remove("d-none");
      resultCard.scrollIntoView({ behavior: "smooth", block: "center" });
      showToast("Doa berjaya dihantar untuk disimpan ke doa.db.enc!", "success");
      pendingPayload = null;
    } catch (err) {
      confirmModal?.hide();
      showToast(err.message || "Gagal menghantar doa.", "danger");
      if (err instanceof ConfigurationError) {
        connectionModal?.show();
      }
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
  const refBadge = document.getElementById("pendingDoaRef");
  const catBadge = document.getElementById("pendingDoaCategory");
  const phoneEl = document.getElementById("pendingDoaPhone");
  const whatsappBtn = document.getElementById("requestWhatsappBtn");
  const unlockForm = document.getElementById("unlockDoaForm");
  const secretKeyInput = document.getElementById("unlockSecretKey");
  const unlockedCard = document.getElementById("unlockedDoaCard");
  const unlockedSender = document.getElementById("unlockedSenderName");
  const unlockedCategory = document.getElementById("unlockedCategory");
  const unlockedContent = document.getElementById("unlockedDoaContent");
  const completeBtn = document.getElementById("markCompletedBtn");

  const connectionModal = initConnectionSettingsModal();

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

  function selectPendingDoa(pending, { scrollToUnlock = false } = {}) {
    if (!pending) {
      return;
    }
    if (activeDoaId !== pending.id) {
      activeSecretKey = null;
      secretKeyInput.value = "";
      unlockedCard.classList.add("d-none");
    }

    activeDoaId = pending.id;
    pendingCard.classList.remove("d-none");
    refBadge.textContent = `Rujukan: ${pending.id.slice(0, 8).toUpperCase()}`;
    catBadge.textContent = pending.category;
    if (phoneEl) {
      phoneEl.textContent = pending.sender_phone_display || "-";
    }
    whatsappBtn.href = pending.whatsapp_url;

    highlightActiveQueueItem();

    if (scrollToUnlock) {
      pendingCard.scrollIntoView({ behavior: "smooth", block: "center" });
      secretKeyInput?.focus();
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

    const catEl = document.createElement("span");
    catEl.className = "badge rounded-pill text-bg-light border";
    catEl.textContent = item.category;

    topRow.append(refEl, catEl);

    const metaRow = document.createElement("div");
    metaRow.className = "d-flex justify-content-between align-items-center flex-wrap gap-1 small text-secondary mb-2";

    const phoneWrap = document.createElement("span");
    const phoneIcon = document.createElement("i");
    phoneIcon.className = "bi bi-telephone me-1";
    phoneWrap.appendChild(phoneIcon);
    const phoneText = document.createElement("strong");
    phoneText.textContent = item.sender_phone_display || "-";
    phoneWrap.append("No. Pengirim: ", phoneText);

    const timeEl = document.createElement("span");
    timeEl.className = "text-muted";
    timeEl.textContent = formatDoaTimestamp(item.created_at);

    metaRow.append(phoneWrap, timeEl);

    const actionsRow = document.createElement("div");
    actionsRow.className = "d-flex flex-wrap gap-2";

    const waLink = document.createElement("a");
    waLink.href = item.whatsapp_url;
    waLink.target = "_blank";
    waLink.rel = "noopener noreferrer";
    waLink.className =
      "btn btn-sm btn-krd-secondary btn-doa-action flex-fill d-flex align-items-center justify-content-center gap-1";
    const waIcon = document.createElement("i");
    waIcon.className = "bi bi-whatsapp";
    const waLabel = document.createElement("span");
    waLabel.textContent = "Mohon Key (WhatsApp)";
    waLink.append(waIcon, waLabel);
    waLink.addEventListener("click", (event) => {
      event.stopPropagation();
      selectPendingDoa(item);
    });

    const keyBtn = document.createElement("button");
    keyBtn.type = "button";
    keyBtn.className =
      "btn btn-sm btn-krd-outline btn-doa-action d-flex align-items-center justify-content-center gap-1 px-3";
    const keyIcon = document.createElement("i");
    keyIcon.className = "bi bi-key";
    const keyLabel = document.createElement("span");
    keyLabel.textContent = "Masukkan Key";
    keyBtn.append(keyIcon, keyLabel);
    keyBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      selectPendingDoa(item, { scrollToUnlock: true });
    });

    actionsRow.append(waLink, keyBtn);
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
    unlockedCard.classList.add("d-none");
    errorAlert?.classList.add("d-none");
    activeSecretKey = null;
    if (countLabel) {
      countLabel.textContent = "Memuatkan senarai doa...";
    }

    try {
      const feed = await fetchPendingDoaFeed();
      pendingItems = feed.items;

      if (feedMetaLabel) {
        const updatedText = feed.generated_at
          ? `Dikemas kini: ${formatDoaTimestamp(feed.generated_at)}`
          : "Pangkalan data belum mengandungi rekod";
        feedMetaLabel.textContent = `${updatedText} (${feed.source})`;
      }

      if (pendingItems.length === 0) {
        activeDoaId = null;
        if (countLabel) {
          countLabel.textContent = "Tiada doa menunggu";
        }
        pendingListSection?.classList.add("d-none");
        pendingCard.classList.add("d-none");
        emptyState.classList.remove("d-none");
        return;
      }

      if (countLabel) {
        countLabel.textContent = `Menunjukkan ${pendingItems.length} daripada ${feed.total_pending} doa menunggu`;
      }
      emptyState.classList.add("d-none");
      pendingListSection?.classList.remove("d-none");
      renderPendingList();

      const selected = pendingItems.find((item) => item.id === activeDoaId) || pendingItems[0];
      selectPendingDoa(selected);
    } catch (err) {
      pendingItems = [];
      activeDoaId = null;
      pendingListSection?.classList.add("d-none");
      pendingCard.classList.add("d-none");
      emptyState.classList.add("d-none");
      if (countLabel) {
        countLabel.textContent = "Gagal memuatkan data";
      }
      if (errorAlert) {
        errorAlert.textContent = err.message || "Gagal memuatkan senarai doa daripada GitHub.";
        errorAlert.classList.remove("d-none");
      }
    }
  }

  refreshBtn?.addEventListener("click", loadPending);

  unlockForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const selectedItem = pendingItems.find((item) => item.id === activeDoaId);
    if (!selectedItem) {
      showToast("Tiada doa menunggu dipilih.", "warning");
      return;
    }
    try {
      const enteredKey = secretKeyInput.value.trim();
      const unlocked = await unlockPendingDoa(selectedItem, enteredKey);
      activeSecretKey = enteredKey;
      unlockedSender.textContent = unlocked.sender_name;
      unlockedCategory.textContent = unlocked.category;
      unlockedContent.textContent = unlocked.doa_content;
      unlockedCard.classList.remove("d-none");
      unlockedCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
    completeBtn.textContent = "Mengemas kini doa.db.enc...";
    try {
      const res = await completeDoa(activeDoaId, activeSecretKey);
      secretKeyInput.value = "";
      activeSecretKey = null;
      showToast(
        res.syncedToFeed
          ? "Alhamdulillah, doa telah ditanda selesai di dalam doa.db.enc."
          : "Permintaan tanda selesai telah dihantar ke GitHub Actions (~20-30 saat untuk kemas kini).",
        "success"
      );
      await loadPending();
    } catch (err) {
      showToast(err.message || "Gagal menanda doa selesai.", "danger");
      if (err instanceof ConfigurationError) {
        connectionModal?.show();
      }
    } finally {
      completeBtn.disabled = false;
      completeBtn.innerHTML = originalHtml;
    }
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

document.addEventListener("DOMContentLoaded", () => {
  registerServiceWorker();
  initSubmitPage();
  initReadPage();
  initAmalanPage();
});
