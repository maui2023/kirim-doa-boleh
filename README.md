# Kirim Doa (`kirim-doa-boleh`)

Aplikasi Web Progresif (PWA) mudah alih (*mobile-first*) yang ringan untuk membolehkan pengguna menghantar doa peribadi supaya dapat dibacakan oleh jemaah yang sedang beribadah di hadapan Kaabah.

> [!TIP]
> Kod sumber penuh PWA, modul backend Python (`AES-256-GCM` + SQLite3), ujian unit, dan 5 aliran kerja GitHub Actions telah siap dibina. Langkah seterusnya di GitHub ialah menjalankan workflow **Initialize Database** (`initialize-database.yml`) melalui tab **Actions** dan mengaktifkan **GitHub Pages**.

---

## Ringkasan & Objektif Projek

**Kirim Doa** direka untuk menjadi aplikasi yang ringkas, elegan, berinspirasikan nilai Islam, dan mudah digunakan pada peranti mudah alih tanpa memerlukan pendaftaran akaun.

### Objektif Utama

1. Membolehkan pengguna menghantar doa peribadi tanpa perlu mendaftar akaun.
2. Menjana **Secret Key** unik secara kriptografi bagi setiap doa yang dihantar (contoh format: `KRD-8X29-PQ71`).
3. Membolehkan pembaca (*reader*) menerima satu doa berstatus `pending` pada satu masa.
4. Mewajibkan pembaca memohon keizinan daripada pengirim melalui WhatsApp sebelum membaca doa.
5. Membolehkan pengirim memberikan **Secret Key** kepada pembaca yang sah.
6. Membolehkan pembaca membuka (*unlock*) dan menandakan doa sebagai selesai dibaca (`completed`).
7. Menyediakan koleksi **Amalan Harian** yang boleh diakses secara terbuka dan luar talian (*offline*).

---

## Timbunan Teknologi (100% Ekosistem GitHub)

Projek ini menggunakan ekosistem GitHub sepenuhnya tanpa Cloudflare, Firebase, Supabase, pangkalan data luaran, atau perkhidmatan backend berbayar.

| Lapisan | Teknologi |
| --- | --- |
| **Frontend (PWA)** | HTML5, CSS3, Bootstrap 5.3, Vanilla JavaScript (ES6+), Bootstrap Icons |
| **Sokongan PWA** | `manifest.json`, `service-worker.js`, mod paparan *standalone*, cache luar talian untuk aset awam |
| **Hosting** | GitHub Pages |
| **Pemprosesan / Backend** | GitHub Actions, Python 3 |
| **Pangkalan Data** | SQLite3 (`doa.db` sementara dalam runner, disimpan sebagai `doa.db.enc`) |
| **Keselamatan & Enkripsi** | Pustaka Python `cryptography` menggunakan **AES-256-GCM** dan hash **SHA-256** untuk Secret Key |

---

## Seni Bina & Batasan Penting GitHub

GitHub Pages ialah pengehosan statik, manakala GitHub Actions ialah pelari tugas berasaskan peristiwa (*event-driven job runner*), bukan API REST/HTTP yang sentiasa hidup. GitHub Secrets pula hanya boleh diakses di dalam pelaksanaan workflow yang dibenarkan.

Oleh itu, aplikasi ini dipisahkan kepada dua lapisan yang jelas:

1. **Lapisan A — Public PWA (GitHub Pages)**
   - Memaparkan antara muka pengguna (Utama, Kirim Doa, Baca Doa, Amalan Harian).
   - Menyokong templat doa, pautan *click-to-chat* WhatsApp, dan fungsi PWA luar talian.
   - **Tidak pernah** menerima kunci enkripsi, token GitHub (PAT), atau rekod pangkalan data peribadi dalam JavaScript frontend.

2. **Lapisan B — Pemprosesan GitHub Actions (Python + SQLite)**
   - Menyahsulit (*decrypt*) fail `doa.db.enc` sementara di dalam runner GitHub Actions.
   - Menjalankan operasi CRUD menggunakan pertanyaan SQL berparameter (*parameterized queries*).
   - Menyulitkan semula pangkalan data kepada `doa.db.enc`, memadam fail sementara `doa.db`, dan tidak mencetak maklumat peribadi, Secret Key, atau kandungan doa ke dalam log workflow.

### Batasan CRUD Awam Tanpa Nama

Laman web awam yang statik tidak boleh menghantar atau mengambil rekod pangkalan data peribadi secara terus ke GitHub Actions tanpa mekanisme pengesahan yang selamat. Sebarang cubaan meletakkan token GitHub di frontend akan mendedahkan rahsia repositori kepada umum.

Sehubungan itu, pelaksanaan awal menggunakan **aliran kerja berbantukan pentadbir (*admin-mediated workflow*)** atau **simulasi pembangunan tempatan (*local development simulation*)**, sambil mengekalkan seni bina modular supaya backend selamat dapat disambungkan pada masa hadapan tanpa perlu mereka bentuk semula frontend.

---

## Struktur Repositori yang Dirancang

Berdasarkan [idea.md](idea.md), struktur sasaran projek adalah seperti berikut:

```text
kirim-doa-boleh/
├── index.html
├── manifest.json
├── service-worker.js
├── idea.md
├── README.md
├── .gitignore
│
├── assets/
│   ├── css/
│   │   └── style.css
│   ├── js/
│   │   ├── app.js
│   │   ├── doa.js
│   │   └── templates.js
│   ├── images/
│   └── icons/
│
├── pages/
│   ├── home.html
│   ├── submit-doa.html
│   ├── read-doa.html
│   └── amalan.html
│
├── backend/
│   ├── database.py
│   ├── encryption.py
│   ├── doa_service.py
│   ├── requirements.txt
│   └── schema.sql
│
└── .github/
    └── workflows/
        ├── initialize-database.yml
        ├── submit-doa.yml
        ├── request-doa.yml
        ├── unlock-doa.yml
        └── database-maintenance.yml
```

---

## Reka Bentuk Pangkalan Data & Enkripsi

- **Fail Pangkalan Data:** `doa.db` (dicipta sementara semasa pemprosesan) dan `doa.db.enc` (disimpan secara terenkripsi).
- **Jadual Utama:**
  - `doa` — `id` (UUID), `sender_name`, `sender_phone_encrypted`, `doa_content`, `key_hash` (SHA-256), `status` (`pending` / `authorized` / `completed`), `created_at`, `authorized_at`, `read_at`.
  - `doa_templates` — `id`, `title`, `category`, `content`, `language`, `active`.
  - `amalan` — `id`, `title`, `arabic`, `transliteration`, `translation`, `category`, `active`.
- **Keperluan Enkripsi:**
  - Menggunakan **AES-256-GCM** dengan format berversi (`version + nonce + ciphertext + authentication_tag`).
  - *Nonce* rawak unik dijana bagi setiap operasi enkripsi dan *ciphertext* disahkan semasa dekripsi.
  - Kunci enkripsi disimpan dalam GitHub Actions Secret bernama `DOA_ENCRYPTION_KEY` dan tidak pernah dikodkan secara keras (*hardcoded*) dalam kod sumber.

---

## Panduan Persediaan & Konfigurasi

### 1. Konfigurasi GitHub Secrets

Di repositori GitHub anda, pergi ke **Settings > Secrets and variables > Actions** dan tambah secret berikut:

- `DOA_ENCRYPTION_KEY`: Kunci enkripsi selamat yang dijana secara rawak (contohnya kunci 256-bit yang dikodkan dalam format Base64/Hex mengikut pelaksanaan `backend/encryption.py`).

Pastikan juga peraturan keselamatan workflow dipatuhi:
- Gunakan kebenaran minimum pada `GITHUB_TOKEN`.
- Tetapkan *concurrency group* pada workflow pangkalan data bagi mengelakkan penulisan serentak yang merosakkan `doa.db.enc`.
- Jangan benarkan `pull_request` daripada *fork* yang tidak dipercayai mengakses secrets.

### 2. Pengurusan & Pemulihan Pangkalan Data

- **Inisialisasi:** Jalankan workflow `initialize-database.yml` untuk membina skema SQLite awal dan menghasilkan `doa.db.enc`.
- **Penyelenggaraan:** Workflow `database-maintenance.yml` mengesahkan integriti `doa.db.enc`, memadam rekod tamat tempoh mengikut dasar pengekalan, dan menyulitkan semula pangkalan data.
- **Pemulihan (*Recovery*):** Simpan sandaran `DOA_ENCRYPTION_KEY` di pengurus kata laluan yang selamat. Jika `DOA_ENCRYPTION_KEY` hilang, fail `doa.db.enc` tidak boleh dinyahsulit. Untuk pemulihan luar talian, gunakan skrip Python `backend/encryption.py` bersama kunci yang sama ke atas salinan `doa.db.enc`, kemudian padam fail `doa.db` yang telah dinyahsulit sebaik sahaja selesai.

### 3. Penerbitan ke GitHub Pages

1. Pergi ke **Settings > Pages** dalam repositori GitHub.
2. Pada bahagian **Build and deployment**, pilih sumber **Deploy from a branch**.
3. Pilih branch utama (contoh: `main`) dan direktori `/ (root)`.
4. Simpan tetapan dan tunggu GitHub Pages menerbitkan aplikasi PWA.

---

## Ciri Aplikasi & Reka Bentuk UI/UX

- **Tema Warna:** Forest Green (`#173C32`), Soft Gold (`#D6B879`), Warm Cream (`#F7F5EF`), teks Dark Charcoal, kad putih dengan sudut membulat dan bayang lembut.
- **Tipografi:** `Inter` untuk teks biasa dan `Noto Naskh Arabic` untuk teks Arab.
- **Navigasi Bawah (Mobile-First):** 4 menu utama — **Utama**, **Kirim Doa**, **Baca Doa**, dan **Amalan**.
- **Templat Doa & Amalan Harian:**
  - Sekurang-kurangnya 10 templat doa boleh sunting (ibu bapa, pasangan, anak-anak, jodoh, zuriat, kesembuhan, rezeki, keampunan, kejayaan dunia akhirat, keluarga & sahabat).
  - Amalan Harian merangkumi Istighfar, Selawat, Tasbih, Tahmid, Takbir, Doa selepas solat, Zikir pagi/petang, Doa masuk Masjidil Haram, Doa melihat Kaabah, Doa tawaf, dan Doa saie berserta teks Arab, transliterasi Rumi, terjemahan Bahasa Melayu, dan pembilang (*counter*) pilihan.
- **Polisi Cache PWA:** Aset awam, templat doa, dan Amalan Harian boleh dicache untuk kegunaan luar talian; **Secret Key**, rekod peribadi pengguna, dan doa peribadi yang dinyahsulit tidak boleh dicache sama sekali.

---

## Fasa Pembangunan (Pelan Kerja)

1. **Fasa 1 — Prototaip Frontend:** Halaman Utama, Kirim Doa, Baca Doa, Amalan, navigasi bawah Bootstrap 5.3, `manifest.json`, `service-worker.js`, dan data olokan (*mock data*) tempatan.
2. **Fasa 2 — Pangkalan Data & Backend Python:** `schema.sql`, modul SQLite, modul enkripsi AES-256-GCM, penjanaan Secret Key, pengesahan hash, dan fungsi CRUD.
3. **Fasa 3 — GitHub Actions Workflows:** Menyiapkan dan menguji lima workflow pengurusan pangkalan data.
4. **Fasa 4 — Integrasi:** Menyambungkan frontend dengan mekanisme pemprosesan yang disokong serta selamat.
5. **Fasa 5 — Pengujian:** Menguji enkripsi/dekripsi, Secret Key sah dan tidak sah, penghantaran berganda, pelaksanaan workflow serentak, kerosakan pangkalan data, rekod tamat tempoh, mod luar talian PWA, dan responsif mudah alih.
