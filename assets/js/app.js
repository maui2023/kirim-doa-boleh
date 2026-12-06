import { AMALAN_HARIAN, DOA_CATEGORIES, DOA_TEMPLATES } from "./templates.js";
import {
  completeDoaSimulation,
  requestPendingDoaSimulation,
  submitDoaSimulation,
  unlockDoaSimulation,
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
  const instance = window.bootstrap.Toast.getOrCreateInstance(toastEl, { delay: 3200 });
  instance.show();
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
  const secretKeyDisplay = document.getElementById("generatedSecretKey");
  const copyKeyBtn = document.getElementById("copySecretKeyBtn");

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
    try {
      const result = await submitDoaSimulation(pendingPayload);
      confirmModal?.hide();
      form.reset();
      updateCharCount();
      secretKeyDisplay.textContent = result.secretKey;
      resultCard.classList.remove("d-none");
      resultCard.scrollIntoView({ behavior: "smooth", block: "center" });
      showToast("Doa berjaya direkodkan dalam mod simulasi!", "success");
      pendingPayload = null;
    } catch (err) {
      showToast(err.message || "Gagal menghantar doa.", "danger");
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

  const refreshBtn = document.getElementById("refreshPendingBtn");
  const emptyState = document.getElementById("noPendingDoaCard");
  const pendingCard = document.getElementById("pendingDoaCard");
  const refBadge = document.getElementById("pendingDoaRef");
  const catBadge = document.getElementById("pendingDoaCategory");
  const demoHint = document.getElementById("demoKeyHint");
  const whatsappBtn = document.getElementById("requestWhatsappBtn");
  const unlockForm = document.getElementById("unlockDoaForm");
  const secretKeyInput = document.getElementById("unlockSecretKey");
  const unlockedCard = document.getElementById("unlockedDoaCard");
  const unlockedSender = document.getElementById("unlockedSenderName");
  const unlockedCategory = document.getElementById("unlockedCategory");
  const unlockedContent = document.getElementById("unlockedDoaContent");
  const completeBtn = document.getElementById("markCompletedBtn");

  let activeDoaId = null;
  let activeSecretKey = null;

  async function loadPending() {
    unlockedCard.classList.add("d-none");
    const pending = await requestPendingDoaSimulation();
    if (!pending) {
      activeDoaId = null;
      pendingCard.classList.add("d-none");
      emptyState.classList.remove("d-none");
      return;
    }

    activeDoaId = pending.id;
    emptyState.classList.add("d-none");
    pendingCard.classList.remove("d-none");
    refBadge.textContent = `Rujukan: ${pending.id.slice(0, 8).toUpperCase()}`;
    catBadge.textContent = pending.category;
    whatsappBtn.href = pending.whatsapp_url;

    if (pending.is_demo) {
      demoHint.classList.remove("d-none");
    } else {
      demoHint.classList.add("d-none");
    }
  }

  refreshBtn?.addEventListener("click", loadPending);

  unlockForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeDoaId) {
      showToast("Tiada doa menunggu untuk dibuka.", "warning");
      return;
    }
    try {
      const enteredKey = secretKeyInput.value.trim();
      const unlocked = await unlockDoaSimulation(activeDoaId, enteredKey);
      activeSecretKey = enteredKey;
      unlockedSender.textContent = unlocked.sender_name;
      unlockedCategory.textContent = unlocked.category;
      unlockedContent.textContent = unlocked.doa_content;
      unlockedCard.classList.remove("d-none");
      showToast("Doa berjaya dibuka. Semoga Allah memakbulkan doa ini.", "success");
    } catch (err) {
      showToast(err.message || "Secret Key tidak sah.", "danger");
    }
  });

  completeBtn?.addEventListener("click", async () => {
    if (!activeDoaId || !activeSecretKey) {
      return;
    }
    try {
      await completeDoaSimulation(activeDoaId, activeSecretKey);
      secretKeyInput.value = "";
      activeSecretKey = null;
      showToast("Alhamdulillah, doa telah ditanda selesai dibaca.", "success");
      await loadPending();
    } catch (err) {
      showToast(err.message || "Gagal menanda doa selesai.", "danger");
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
