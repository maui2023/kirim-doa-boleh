# Kirim Doa (`kirim-doa-boleh`)

Aplikasi Web Progresif (PWA) mudah alih (*mobile-first*) yang ringan untuk membolehkan pengguna menghantar doa peribadi supaya dapat dibacakan oleh jemaah yang sedang beribadah di hadapan Kaabah.

- **URL Produksi (Cloudflare Workers Dev):** `https://kirim-doa-boleh.mauisabily.workers.dev/`
- **Pangkalan Data:** Cloudflare D1 (`kirim-doa-db`, berasaskan SQLite3) dengan penyulitan **AES-256-GCM** melalui **Cloudflare Worker Secrets** (`DOA_ENCRYPTION_KEY`).

---

## Ringkasan & Objektif Projek

**Kirim Doa** direka untuk menjadi aplikasi yang ringkas, elegan, berinspirasikan nilai Islam, dan mudah digunakan pada peranti mudah alih tanpa memerlukan pendaftaran akaun.

### Objektif Utama

1. Membolehkan pengguna menghantar doa peribadi tanpa perlu mendaftar akaun dan menyimpannya terus ke **Cloudflare D1** supaya boleh dilihat oleh pembaca lain secara masa nyata.
2. Menjana **Secret Key** unik secara kriptografi bagi setiap doa (`KRD-8X29-PQ71`) serta menyulitkan nama pengirim dan kandungan doa menggunakan **AES-256-GCM** di pelayar sebelum dihantar.
3. Memaparkan senarai **5 doa dikirim** terkini yang berstatus `pending` di halaman **Baca Doa** berserta rujukan, kategori, dan nombor pengirim.
4. Mewajibkan pembaca memohon keizinan daripada pengirim melalui pautan **WhatsApp** (`wa.me`) sebelum menyahsulit kandungan doa.
5. Membolehkan pembaca membuka (*unlock*) doa menggunakan **Secret Key** yang diberi oleh pengirim dan menandakan doa sebagai selesai dibaca (`completed`) di dalam Cloudflare D1.
6. Menyediakan koleksi **Amalan Harian** yang boleh diakses secara terbuka dan luar talian (*offline*).

---

## Timbunan Teknologi (Cloudflare Workers + D1)

| Lapisan | Teknologi |
| --- | --- |
| **Frontend (PWA)** | HTML5, CSS3, Bootstrap 5.3, Vanilla JavaScript (ES6+), Bootstrap Icons, WebCrypto AES-256-GCM |
| **Sokongan PWA** | `manifest.json`, `service-worker.js`, mod paparan *standalone*, cache luar talian untuk aset awam |
| **Hosting & Runtime API** | Cloudflare Workers Static Assets + Worker API (`src/worker.js`, `wrangler.jsonc`) |
| **Pangkalan Data** | Cloudflare D1 (`migrations/0001_init.sql`) |
| **Keselamatan & Enkripsi** | AES-256-GCM (`KRD1`) untuk nombor telefon (`DOA_ENCRYPTION_KEY` dalam Worker Secret), AES-256-GCM untuk payload doa (*Secret Key*), dan hash SHA-256 |
| **Alternatif Tempatan / CLI Python** | `backend/` (SQLite3 + `cryptography` + pelayan HTTP `backend/server.py`) untuk pembangunan & ujian luar talian |

---

## Seni Bina Keselamatan & Penyulitan

1. **Tiada Rahsia dalam Kod Frontend atau Repositori:**
   - Kunci penyulitan pangkalan data (`DOA_ENCRYPTION_KEY`) disimpan **hanya** di dalam **Cloudflare Worker Secrets** (`wrangler secret put DOA_ENCRYPTION_KEY`).
   - `.assetsignore` menghalang fail bukan awam (`src/`, `backend/`, `tests/`, `migrations/`, `wrangler.jsonc`, `README.md`, `idea.md`) daripada didedahkan sebagai aset statik.
2. **Penyulitan Dua Lapisan:**
   - **Nombor telefon pengirim (`sender_phone_encrypted`):** Disulitkan menggunakan `DOA_ENCRYPTION_KEY` (AES-256-GCM dengan AAD = UUID doa) di Cloudflare Worker sebelum disimpan ke D1, dan hanya dinyahsulit di sisi Worker untuk menjana pautan `wa.me` pada `/api/pending`.
   - **Identiti & kandungan doa (`payload_encrypted`):** Disulitkan di pelayar pengirim menggunakan kunci terbitan `Secret Key` (`SHA-256("kirim-doa-payload-v1:" + secretKey)`) dengan AES-256-GCM sebelum dihantar ke `/api/submit`. Hanya pembaca yang mendapat *Secret Key* daripada pengirim boleh menyahsulit `sender_name` dan `doa_content`.
3. **Navigasi PWA & Cloudflare Workers Assets:**
   - `wrangler.jsonc` menetapkan `"html_handling": "drop-trailing-slash"` supaya laluan seperti `/pages/submit-doa.html`, `/pages/read-doa.html`, dan `/pages/amalan.html` dipaparkan terus dengan status `200 OK` tanpa ubah hala `307`.
   - `service-worker.js` (`kirim-doa-public-v4`) menggunakan strategi *network-first* untuk navigasi serta membuang bendera `redirected` (`stripRedirectFlag`) bagi mengelakkan ralat `ERR_FAILED` pada pelayar.

---

## Struktur Repositori

```text
kirim-doa-boleh/
├── index.html
├── manifest.json
├── service-worker.js
├── wrangler.jsonc
├── .assetsignore
├── README.md
├── idea.md
│
├── src/
│   └── worker.js              # Cloudflare Worker API (/api/health, /api/pending, /api/submit, /api/unlock, /api/complete)
│
├── migrations/
│   └── 0001_init.sql          # Skema & indeks Cloudflare D1
│
├── assets/
│   ├── css/style.css
│   ├── js/
│   │   ├── config.js          # Konfigurasi domain & laluan API (/api)
│   │   ├── doa.js             # Modul WebCrypto AES-256-GCM & klien API D1
│   │   ├── templates.js       # 10 templat doa & 12 amalan harian
│   │   └── app.js             # Pengawal UI untuk semua halaman
│   ├── images/kaabah-hero.svg
│   └── icons/
│
├── pages/
│   ├── home.html
│   ├── submit-doa.html
│   ├── read-doa.html
│   └── amalan.html
│
├── backend/                   # Utiliti CLI & pelayan tempatan Python (doa.db.enc)
│   ├── database.py
│   ├── encryption.py
│   ├── doa_service.py
│   ├── server.py
│   ├── requirements.txt
│   └── schema.sql
│
└── tests/
    ├── test_backend.py        # Ujian unit & integrasi Python
    └── test_worker.mjs        # Ujian unit & D1 mock untuk src/worker.js
```

---

## Panduan Persediaan & Deployment Cloudflare Workers + D1

### 1. Cipta Pangkalan Data Cloudflare D1

```bash
npx wrangler d1 create kirim-doa-db
```

Salin `database_id` yang dipulangkan dan gantikan nilai `REPLACE_WITH_YOUR_D1_DATABASE_ID` di dalam [wrangler.jsonc](wrangler.jsonc).

### 2. Jalankan Migrasi Skema D1

```bash
npx wrangler d1 migrations apply kirim-doa-db --remote
```

### 3. Tetapkan Secret Penyulitan (`DOA_ENCRYPTION_KEY`)

Jana kunci 256-bit (contoh: `openssl rand -hex 32`) dan simpan sebagai Cloudflare Worker Secret:

```bash
npx wrangler secret put DOA_ENCRYPTION_KEY
```

> [!IMPORTANT]
> Simpan salinan `DOA_ENCRYPTION_KEY` di pengurus kata laluan yang selamat. Jika kunci ini hilang atau ditukar, rekod `sender_phone_encrypted` sedia ada di dalam D1 tidak dapat dinyahsulit.

### 4. Deploy ke Cloudflare Workers

```bash
npx wrangler deploy
```

Aplikasi akan aktif di `https://kirim-doa-boleh.mauisabily.workers.dev/`.

### 5. Pembangunan & Ujian Tempatan

- **Ujian Cloudflare Worker (`src/worker.js`) + D1 Mock:**
  ```bash
  node --test tests/test_worker.mjs
  ```
- **Ujian Backend Python (`backend/`):**
  ```bash
  python3 -m unittest discover -s tests -v
  ```
- **Menjalankan secara tempatan dengan Wrangler:**
  ```bash
  npx wrangler d1 migrations apply kirim-doa-db --local
  npx wrangler dev
  ```

---

## Ciri Aplikasi & Reka Bentuk UI/UX

- **Tema Warna:** Forest Green (`#173C32`), Soft Gold (`#D6B879`), Warm Cream (`#F7F5EF`), teks Dark Charcoal, kad putih dengan sudut membulat dan bayang lembut.
- **Tipografi:** `Inter` untuk teks biasa dan `Noto Naskh Arabic` untuk teks Arab.
- **Navigasi Bawah (Mobile-First):** 4 menu utama — **Utama**, **Kirim Doa**, **Baca Doa**, dan **Amalan**.
- **Polisi Cache PWA:** Aset awam, templat doa, dan Amalan Harian boleh dicache untuk kegunaan luar talian; laluan `/api/*`, *Secret Key*, rekod peribadi pengguna, dan doa yang dinyahsulit tidak dicache sama sekali.
