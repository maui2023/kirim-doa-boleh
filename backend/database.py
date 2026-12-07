"""Encrypted SQLite3 database lifecycle management for Kirim Doa."""

from __future__ import annotations

import os
import sqlite3
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from backend.encryption import decrypt_file, encrypt_file, load_key

DEFAULT_ENC_DB_PATH = Path("doa.db.enc")
SCHEMA_PATH = Path(__file__).with_name("schema.sql")

SEED_DOA_TEMPLATES: list[tuple[str, str, str, str]] = [
    (
        "Doa Untuk Ibu dan Ayah",
        "Keluarga",
        "Ya Allah, ampunilah dosa kedua ibu bapaku, rahmatilah mereka berdua sebagaimana mereka mendidikku sewaktu kecil. Kurniakanlah kepada mereka kesihatan yang baik, ketenangan hati, dan syurga-Mu.",
        "ms",
    ),
    (
        "Doa Untuk Pasangan",
        "Pasangan",
        "Ya Allah, berkatilah hubungan kami, lembutkanlah hati kami untuk saling menyayangi dan memahami kerana-Mu, serta jadikanlah rumah tangga kami sumber sakinah, mawaddah dan rahmah.",
        "ms",
    ),
    (
        "Doa Untuk Anak-Anak",
        "Keluarga",
        "Ya Allah, jadikanlah anak-anakku anak yang soleh dan solehah, taat kepada-Mu dan berbakti kepada kedua ibu bapanya. Lindungilah mereka serta kurniakanlah ilmu yang bermanfaat.",
        "ms",
    ),
    (
        "Doa Memohon Jodoh",
        "Jodoh",
        "Ya Allah, kurniakanlah kepadaku pasangan hidup yang beriman, berakhlak mulia, dan mampu membimbingku menuju keredhaan-Mu pada waktu yang terbaik menurut ketentuan-Mu.",
        "ms",
    ),
    (
        "Doa Memohon Zuriat",
        "Zuriat",
        "Ya Allah, kurniakanlah kepada kami zuriat yang baik, sihat, dan soleh sebagai penyejuk mata kami. Sesungguhnya Engkau Maha Mendengar segala doa.",
        "ms",
    ),
    (
        "Doa Kesembuhan",
        "Kesihatan",
        "Ya Allah, Tuhan sekalian manusia, hilangkanlah kesakitan ini dan sembuhkanlah dengan kesembuhan yang sempurna tanpa meninggalkan sebarang penyakit.",
        "ms",
    ),
    (
        "Doa Murah Rezeki",
        "Rezeki",
        "Ya Allah, luaskanlah rezekiku yang halal lagi diberkati, cukupkanlah keperluanku dengan kurniaan-Mu, dan jauhkanlah diriku daripada rezeki yang haram serta bebanan hutang.",
        "ms",
    ),
    (
        "Doa Keampunan",
        "Keampunan",
        "Ya Allah, ampunilah segala dosaku yang lalu dan yang akan datang, yang tersembunyi mahupun yang nyata. Terimalah taubatku dan tetapkanlah hatiku di atas ketaatan.",
        "ms",
    ),
    (
        "Doa Kejayaan Dunia dan Akhirat",
        "Kejayaan",
        "Ya Allah, kurniakanlah kepada kami kebaikan di dunia dan kebaikan di akhirat, permudahkanlah segala urusan kami, dan lindungilah kami daripada azab neraka.",
        "ms",
    ),
    (
        "Doa Untuk Keluarga dan Sahabat",
        "Keluarga",
        "Ya Allah, peliharalah seluruh ahli keluargaku dan sahabat-sahabatku di mana sahaja mereka berada. Satukanlah hati kami dalam kebaikan dan permudahkanlah urusan hidup mereka.",
        "ms",
    ),
]

SEED_AMALAN: list[tuple[str, str, str, str, str]] = [
    (
        "Istighfar",
        "أَسْتَغْفِرُ اللَّهَ الْعَظِيمَ",
        "Astaghfirullahal 'Azim",
        "Aku memohon keampunan kepada Allah Yang Maha Agung.",
        "Zikir Asas",
    ),
    (
        "Selawat Ke Atas Nabi SAW",
        "اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ وَعَلَى آلِ مُحَمَّدٍ",
        "Allahumma salli 'ala Muhammad wa 'ala ali Muhammad",
        "Ya Allah, limpahkanlah selawat ke atas Nabi Muhammad dan keluarga baginda.",
        "Zikir Asas",
    ),
    (
        "Tasbih",
        "سُبْحَانَ اللَّهِ",
        "Subhanallah",
        "Maha Suci Allah.",
        "Zikir Asas",
    ),
    (
        "Tahmid",
        "الْحَمْدُ لِلَّهِ",
        "Alhamdulillah",
        "Segala puji bagi Allah.",
        "Zikir Asas",
    ),
    (
        "Takbir",
        "اللَّهُ أَكْبَرُ",
        "Allahu Akbar",
        "Allah Maha Besar.",
        "Zikir Asas",
    ),
    (
        "Doa Kebaikan Dunia & Akhirat",
        "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ",
        "Rabbana atina fid-dunya hasanatan wa fil-akhirati hasanatan wa qina 'adhaban-nar",
        "Wahai Tuhan kami, berilah kami kebaikan di dunia dan kebaikan di akhirat, serta peliharalah kami daripada azab neraka. (Al-Baqarah: 201)",
        "Doa Harian",
    ),
    (
        "Zikir Pagi",
        "أَصْبَحْنَا وَأَصْبَحَ الْمُلْكُ لِلَّهِ وَالْحَمْدُ لِلَّهِ",
        "Asbahna wa asbahal-mulku lillahi wal-hamdu lillah",
        "Kami berpagi hari dan kerajaan adalah milik Allah, serta segala puji bagi Allah.",
        "Pagi & Petang",
    ),
    (
        "Zikir Petang",
        "أَمْسَيْنَا وَأَمْسَى الْمُلْكُ لِلَّهِ وَالْحَمْدُ لِلَّهِ",
        "Amsayna wa amsal-mulku lillahi wal-hamdu lillah",
        "Kami berpetang hari dan kerajaan adalah milik Allah, serta segala puji bagi Allah.",
        "Pagi & Petang",
    ),
    (
        "Doa Masuk Masjidil Haram",
        "اللَّهُمَّ افْتَحْ لِي أَبْوَابَ رَحْمَتِكَ",
        "Allahummaf-tah li abwaba rahmatik",
        "Ya Allah, bukakanlah untukku pintu-pintu rahmat-Mu.",
        "Ibadah Haramain",
    ),
    (
        "Doa Melihat Kaabah",
        "اللَّهُمَّ زِدْ هَذَا الْبَيْتَ تَشْرِيفًا وَتَعْظِيمًا وَتَكْرِيمًا وَمَهَابَةً",
        "Allahumma zid hadhal-bayta tashrifan wa ta'ziman wa takriman wa mahabah",
        "Ya Allah, tambahkanlah kemuliaan, keagungan, penghormatan, dan kehebatan bagi Baitullah ini.",
        "Ibadah Haramain",
    ),
    (
        "Doa Ketika Tawaf (Rukun Yamani ke Hajar Aswad)",
        "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ",
        "Rabbana atina fid-dunya hasanatan wa fil-akhirati hasanatan wa qina 'adhaban-nar",
        "Wahai Tuhan kami, berilah kami kebaikan di dunia dan kebaikan di akhirat, serta peliharalah kami daripada azab neraka.",
        "Ibadah Haramain",
    ),
    (
        "Zikir Ketika Saie",
        "إِنَّ الصَّفَا وَالْمَرْوَةَ مِنْ شَعَائِرِ اللَّهِ",
        "Innas-Safa wal-Marwata min sha'a'irillah",
        "Sesungguhnya Safa dan Marwah itu sebahagian daripada syiar agama Allah. (Al-Baqarah: 158)",
        "Ibadah Haramain",
    ),
]


def _secure_delete(path: Path) -> None:
    """Overwrite and remove a temporary plaintext database file."""
    if not path.exists():
        return
    try:
        size = path.stat().st_size
        if size > 0:
            with path.open("r+b") as handle:
                handle.write(b"\x00" * size)
                handle.flush()
                os.fsync(handle.fileno())
    finally:
        path.unlink(missing_ok=True)


def _ensure_schema_migrations(conn: sqlite3.Connection) -> None:
    """Add any newly introduced columns or tables to existing encrypted databases safely."""
    cols = {
        row[1]
        for row in conn.execute("PRAGMA table_info(doa)").fetchall()
    }
    if cols and "payload_encrypted" not in cols:
        conn.execute("ALTER TABLE doa ADD COLUMN payload_encrypted TEXT")
    if cols and "prayer_location" not in cols:
        conn.execute("ALTER TABLE doa ADD COLUMN prayer_location TEXT NOT NULL DEFAULT 'Makkah'")
    if cols and "visibility" not in cols:
        conn.execute("ALTER TABLE doa ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'")
    if cols:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_doa_status_location_created ON doa (status, prayer_location, created_at)"
        )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS doa_stats (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            total_submitted INTEGER NOT NULL DEFAULT 0,
            total_completed INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        )
        """
    )
    now_iso = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        INSERT OR IGNORE INTO doa_stats (id, total_submitted, total_completed, updated_at)
        SELECT
            1,
            COUNT(*),
            COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0),
            ?
        FROM doa
        """,
        (now_iso,),
    )


def _apply_schema_and_seed(conn: sqlite3.Connection, schema_path: Path = SCHEMA_PATH) -> None:
    """Create tables and insert initial seed templates and amalan if empty."""
    conn.executescript(schema_path.read_text(encoding="utf-8"))
    _ensure_schema_migrations(conn)

    template_count = conn.execute("SELECT COUNT(*) FROM doa_templates").fetchone()[0]
    if template_count == 0:
        conn.executemany(
            "INSERT INTO doa_templates (title, category, content, language, active) VALUES (?, ?, ?, ?, 1)",
            SEED_DOA_TEMPLATES,
        )

    amalan_count = conn.execute("SELECT COUNT(*) FROM amalan").fetchone()[0]
    if amalan_count == 0:
        conn.executemany(
            "INSERT INTO amalan (title, arabic, transliteration, translation, category, active) VALUES (?, ?, ?, ?, ?, 1)",
            SEED_AMALAN,
        )


def initialize_database(
    enc_path: Path = DEFAULT_ENC_DB_PATH,
    key_str: str | None = None,
    schema_path: Path = SCHEMA_PATH,
    overwrite: bool = False,
) -> None:
    """Initialize a fresh encrypted SQLite database at enc_path."""
    if enc_path.exists() and not overwrite:
        raise FileExistsError(
            f"Encrypted database already exists at {enc_path}. Pass overwrite=True to reinitialize."
        )
    key = load_key(key_str)
    with tempfile.TemporaryDirectory(prefix="kirim_doa_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "doa.db"
        conn = sqlite3.connect(tmp_db)
        try:
            _apply_schema_and_seed(conn, schema_path=schema_path)
            conn.commit()
        finally:
            conn.close()
        encrypt_file(tmp_db, enc_path, key)
        _secure_delete(tmp_db)


@contextmanager
def encrypted_db_session(
    enc_path: Path = DEFAULT_ENC_DB_PATH,
    key_str: str | None = None,
    read_only: bool = False,
) -> Iterator[sqlite3.Connection]:
    """Decrypt doa.db.enc to a temporary SQLite DB, yield connection, re-encrypt, and clean up."""
    key = load_key(key_str)
    with tempfile.TemporaryDirectory(prefix="kirim_doa_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "doa.db"
        decrypt_file(enc_path, tmp_db, key)
        conn = sqlite3.connect(tmp_db)
        conn.row_factory = sqlite3.Row
        try:
            if not read_only:
                _ensure_schema_migrations(conn)
            yield conn
            if not read_only:
                conn.commit()
        finally:
            conn.close()
            if not read_only:
                encrypt_file(tmp_db, enc_path, key)
            _secure_delete(tmp_db)


def verify_encrypted_database(
    enc_path: Path = DEFAULT_ENC_DB_PATH,
    key_str: str | None = None,
) -> dict[str, int | str]:
    """Verify AES-GCM integrity and SQLite PRAGMA integrity_check without leaking PII."""
    with encrypted_db_session(enc_path=enc_path, key_str=key_str, read_only=True) as conn:
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise sqlite3.DatabaseError(f"SQLite integrity check failed: {integrity}")
        total_doa = conn.execute("SELECT COUNT(*) FROM doa").fetchone()[0]
        pending_doa = conn.execute(
            "SELECT COUNT(*) FROM doa WHERE status = 'pending'"
        ).fetchone()[0]
        completed_doa = conn.execute(
            "SELECT COUNT(*) FROM doa WHERE status = 'completed'"
        ).fetchone()[0]
        return {
            "integrity": integrity,
            "total_doa": int(total_doa),
            "pending_doa": int(pending_doa),
            "completed_doa": int(completed_doa),
        }
