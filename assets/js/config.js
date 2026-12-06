// Konfigurasi awam repositori & sambungan backend (TIADA token atau secret key di sini).
export const APP_CONFIG = {
  githubOwner: "maui2023",
  githubRepo: "kirim-doa-boleh",
  githubBranch: "main",
  // Jika anda hoskan Cloudflare Worker / Relay (rujuk relay/cloudflare-worker.js),
  // masukkan URL penuh di sini supaya pelawat awam boleh simpan terus tanpa login GitHub.
  dispatchRelayUrl: ""
};
