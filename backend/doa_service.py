"""Business logic, validation, CRUD operations, and CLI for Kirim Doa."""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from backend.database import (
    DEFAULT_ENC_DB_PATH,
    encrypted_db_session,
    initialize_database,
    verify_encrypted_database,
)
from backend.encryption import (
    decrypt_doa_payload,
    decrypt_text,
    encrypt_doa_payload,
    encrypt_text,
    generate_secret_key,
    hash_secret_key,
    load_key,
    verify_secret_key,
)

MAX_NAME_LENGTH = 100
MAX_CATEGORY_LENGTH = 60
MAX_DOA_LENGTH = 2000
DEFAULT_RETENTION_DAYS = 90
DEFAULT_FEED_PATH = Path("data/pending-doa.json")
DEFAULT_FEED_LIMIT = 5
DEFAULT_PUBLIC_FEED_LIMIT = 100
VALID_STATUSES = ("pending", "authorized", "completed")
VALID_PRAYER_LOCATIONS = ("Makkah", "Madinah")
VALID_VISIBILITIES = ("private", "public")

# Malaysian mobile number: 01x-xxxxxxx(x) or +601x... or 601x...
_MY_PHONE_RE = re.compile(r"^601[0-9]{8,9}$")
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


class ValidationError(ValueError):
    """Raised when user input fails validation."""


class DoaNotFoundError(LookupError):
    """Raised when a requested doa record does not exist."""


class AuthorizationError(PermissionError):
    """Raised when Secret Key verification fails."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


def validate_malaysian_phone(phone: str) -> str:
    """Normalize and validate a Malaysian mobile phone number to 601xxxxxxxx format."""
    cleaned = re.sub(r"[\s\-()+]", "", phone or "")
    if cleaned.startswith("01"):
        cleaned = "60" + cleaned[1:]
    if not _MY_PHONE_RE.match(cleaned):
        raise ValidationError(
            "Nombor WhatsApp tidak sah. Sila masukkan nombor telefon bimbit Malaysia yang sah (contoh: 0123456789)."
        )
    return cleaned


def normalize_prayer_location(prayer_location: str | None) -> str:
    """Validate and normalize prayer_location to 'Makkah' or 'Madinah'."""
    cleaned = (prayer_location or "Makkah").strip().lower()
    if not cleaned or cleaned == "makkah":
        return "Makkah"
    if cleaned == "madinah":
        return "Madinah"
    raise ValidationError("Lokasi bacaan doa tidak sah. Pilih Makkah atau Madinah.")


def normalize_visibility(visibility: str | None) -> str:
    """Validate and normalize visibility to 'private' or 'public'."""
    cleaned = (visibility or "private").strip().lower()
    if not cleaned or cleaned == "private":
        return "private"
    if cleaned in ("public", "terbuka"):
        return "public"
    raise ValidationError("Mod privasi tidak sah. Pilih private atau public.")


def normalize_visibility_filter(visibility: str | None) -> str | None:
    """Validate and normalize visibility filter ('all'/'semua'/empty -> None, 'public', 'private')."""
    cleaned = (visibility or "").strip().lower()
    if not cleaned or cleaned in ("all", "semua"):
        return None
    if cleaned in ("public", "terbuka"):
        return "public"
    if cleaned == "private":
        return "private"
    raise ValidationError("Penapis mod privasi tidak sah. Pilih all, public, atau private.")


def validate_doa_submission(
    sender_name: str,
    sender_phone: str,
    doa_content: str,
    category: str = "Umum",
) -> tuple[str, str, str, str]:
    """Validate and normalize submission fields."""
    name = (sender_name or "").strip()
    if not name or len(name) > MAX_NAME_LENGTH:
        raise ValidationError(
            f"Nama pengirim wajib diisi (maksimum {MAX_NAME_LENGTH} aksara)."
        )

    normalized_phone = validate_malaysian_phone(sender_phone)

    content = (doa_content or "").strip()
    if not content or len(content) > MAX_DOA_LENGTH:
        raise ValidationError(
            f"Kandungan doa wajib diisi (maksimum {MAX_DOA_LENGTH} aksara)."
        )

    cat = (category or "Umum").strip() or "Umum"
    if len(cat) > MAX_CATEGORY_LENGTH:
        raise ValidationError(
            f"Kategori tidak boleh melebihi {MAX_CATEGORY_LENGTH} aksara."
        )

    return name, normalized_phone, content, cat


def submit_doa(
    conn: sqlite3.Connection,
    key: bytes,
    sender_name: str,
    sender_phone: str,
    doa_content: str,
    category: str = "Umum",
    retention_days: int = DEFAULT_RETENTION_DAYS,
    doa_id: str | None = None,
    key_hash: str | None = None,
    payload_encrypted: str | None = None,
    prayer_location: str = "Makkah",
    visibility: str = "private",
) -> dict[str, str]:
    """Insert a new pending doa and return its ID and Secret Key (or precomputed hash status)."""
    name, phone, content, cat = validate_doa_submission(
        sender_name, sender_phone, doa_content, category
    )
    resolved_location = normalize_prayer_location(prayer_location)
    resolved_visibility = normalize_visibility(visibility)
    if doa_id:
        try:
            resolved_id = str(uuid.UUID(doa_id.strip()))
        except ValueError as exc:
            raise ValidationError("UUID doa tidak sah.") from exc
    else:
        resolved_id = str(uuid.uuid4())

    if key_hash is not None or payload_encrypted is not None:
        normalized_hash = (key_hash or "").strip().lower()
        if not _SHA256_HEX_RE.match(normalized_hash):
            raise ValidationError("key_hash tidak sah.")
        token = (payload_encrypted or "").strip()
        if not token:
            raise ValidationError("payload_encrypted wajib diisi.")
        resolved_key_hash = normalized_hash
        resolved_payload_encrypted = token
        returned_secret_key = ""
    else:
        secret_key = generate_secret_key()
        resolved_key_hash = hash_secret_key(secret_key)
        resolved_payload_encrypted = encrypt_doa_payload(
            name, content, secret_key, resolved_id
        )
        returned_secret_key = secret_key

    phone_encrypted = encrypt_text(phone, key, aad=resolved_id.encode("utf-8"))

    now = _utc_now()
    expires = now + timedelta(days=max(1, retention_days))

    now_iso = _iso(now)
    conn.execute(
        """
        INSERT INTO doa (
            id, sender_name, sender_phone_encrypted, category, prayer_location, visibility,
            doa_content, key_hash, payload_encrypted, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        """,
        (
            resolved_id,
            name,
            phone_encrypted,
            cat,
            resolved_location,
            resolved_visibility,
            content,
            resolved_key_hash,
            resolved_payload_encrypted,
            now_iso,
            _iso(expires),
        ),
    )
    conn.execute(
        """
        INSERT INTO doa_stats (id, total_submitted, total_completed, updated_at)
        VALUES (1, 1, 0, ?)
        ON CONFLICT(id) DO UPDATE SET
            total_submitted = total_submitted + 1,
            updated_at = excluded.updated_at
        """,
        (now_iso,),
    )
    result = {
        "id": resolved_id,
        "status": "pending",
        "prayer_location": resolved_location,
        "visibility": resolved_visibility,
        "created_at": now_iso,
    }
    if returned_secret_key and resolved_visibility != "public":
        result["secret_key"] = returned_secret_key
    return result


def format_phone_display(phone: str) -> str:
    """Format normalized Malaysian phone number for display."""
    digits = re.sub(r"\D", "", phone or "")
    match = re.match(r"^60(1\d)(\d{3,4})(\d{4})$", digits)
    if match:
        return f"+60{match.group(1)}-{match.group(2)} {match.group(3)}"
    return f"+{digits}" if digits else "-"


def build_whatsapp_request_url(
    phone: str,
    doa_id: str,
    prayer_location: str = "Makkah",
) -> str:
    """Build a WhatsApp click-to-chat URL with prefilled authorization request."""
    place = "Masjid Nabawi" if prayer_location == "Madinah" else "Masjidil Haram"
    message = (
        f"Assalamualaikum. Saya berada di {place} dan ingin memohon keizinan "
        f"untuk membacakan doa kiriman anda (Rujukan: {doa_id[:8].upper()}). "
        "Sila balas dengan Secret Key anda jika bersetuju. Terima kasih."
    )
    return f"https://wa.me/{phone}?text={quote(message, safe='')}"


def list_pending_doa_feed(
    conn: sqlite3.Connection,
    key: bytes,
    limit: int = DEFAULT_FEED_LIMIT,
    prayer_location: str | None = None,
    visibility: str | None = None,
) -> dict[str, Any]:
    """Build sanitized public queue feed (up to limit pending records) from encrypted DB."""
    now = _utc_now()
    now_iso = _iso(now)
    raw_location = (prayer_location or "").strip() if prayer_location is not None else ""
    if raw_location.lower() in ("all", "semua"):
        resolved_location = None
    elif raw_location:
        resolved_location = normalize_prayer_location(raw_location)
    else:
        resolved_location = None

    resolved_visibility = normalize_visibility_filter(visibility)

    base_where_sql = "status = 'pending' AND expires_at > ?"
    base_params: list[Any] = [now_iso]
    if resolved_location is not None:
        base_where_sql += " AND prayer_location = ?"
        base_params.append(resolved_location)

    public_pending_count = int(
        conn.execute(
            f"SELECT COUNT(*) FROM doa WHERE {base_where_sql} AND visibility = 'public'",
            tuple(base_params),
        ).fetchone()[0]
    )

    where_sql = base_where_sql
    params = list(base_params)
    if resolved_visibility is not None:
        where_sql += " AND visibility = ?"
        params.append(resolved_visibility)

    total_pending = int(
        conn.execute(
            f"SELECT COUNT(*) FROM doa WHERE {where_sql}",
            tuple(params),
        ).fetchone()[0]
    )
    rows = conn.execute(
        f"""
        SELECT id, sender_name, sender_phone_encrypted, category, prayer_location, visibility,
               doa_content, payload_encrypted, status, created_at
        FROM doa
        WHERE {where_sql}
        ORDER BY created_at ASC
        LIMIT ?
        """,
        (*params, max(1, limit)),
    ).fetchall()

    items: list[dict[str, Any]] = []
    for row in rows:
        phone = decrypt_text(
            row["sender_phone_encrypted"], key, aad=row["id"].encode("utf-8")
        )
        row_location = row["prayer_location"] or "Makkah"
        row_visibility = row["visibility"] or "private"
        can_open_without_key = (
            row_visibility == "public"
            and bool(row["sender_name"])
            and row["sender_name"] != "[Tersulit]"
            and bool(row["doa_content"])
            and row["doa_content"] != "[Tersulit]"
        )
        items.append(
            {
                "id": row["id"],
                "category": row["category"],
                "prayer_location": row_location,
                "visibility": row_visibility,
                "can_open_without_key": can_open_without_key,
                "status": row["status"],
                "created_at": row["created_at"],
                "sender_phone_display": format_phone_display(phone),
                "whatsapp_url": build_whatsapp_request_url(phone, row["id"], row_location),
                "payload_encrypted": row["payload_encrypted"],
            }
        )

    return {
        "generated_at": _iso(now),
        "prayer_location": "all" if raw_location.lower() in ("all", "semua") else resolved_location,
        "visibility_filter": resolved_visibility or "all",
        "total_pending": total_pending,
        "public_pending_count": public_pending_count,
        "limit": max(1, limit),
        "items": items,
    }


def export_pending_feed(
    conn: sqlite3.Connection,
    key: bytes,
    output_path: Path = DEFAULT_FEED_PATH,
    limit: int = DEFAULT_FEED_LIMIT,
) -> dict[str, Any]:
    """Export sanitized pending queue JSON for static GitHub Pages consumption."""
    feed = list_pending_doa_feed(conn, key, limit=limit)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    tmp_path.write_text(
        json.dumps(feed, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    tmp_path.replace(output_path)
    return feed


def request_pending_doa(
    conn: sqlite3.Connection,
    key: bytes,
    include_whatsapp_url: bool = True,
    prayer_location: str | None = None,
) -> dict[str, Any] | None:
    """Select one eligible pending non-expired doa without exposing sender identity or content."""
    now_iso = _iso(_utc_now())
    resolved_location = (
        normalize_prayer_location(prayer_location)
        if prayer_location is not None and str(prayer_location).strip()
        else None
    )
    where_sql = "status = 'pending' AND expires_at > ?"
    params: list[Any] = [now_iso]
    if resolved_location is not None:
        where_sql += " AND prayer_location = ?"
        params.append(resolved_location)

    row = conn.execute(
        f"""
        SELECT id, sender_phone_encrypted, category, prayer_location, status, created_at
        FROM doa
        WHERE {where_sql}
        ORDER BY created_at ASC
        LIMIT 1
        """,
        tuple(params),
    ).fetchone()
    if row is None:
        return None

    row_location = row["prayer_location"] or "Makkah"
    result: dict[str, Any] = {
        "id": row["id"],
        "category": row["category"],
        "prayer_location": row_location,
        "status": row["status"],
        "created_at": row["created_at"],
    }
    if include_whatsapp_url:
        phone = decrypt_text(
            row["sender_phone_encrypted"], key, aad=row["id"].encode("utf-8")
        )
        result["whatsapp_url"] = build_whatsapp_request_url(phone, row["id"], row_location)
    return result


def unlock_doa(
    conn: sqlite3.Connection,
    doa_id: str,
    secret_key: str = "",
) -> dict[str, str]:
    """Verify Secret Key hash (or allow public doa without key), mark authorized, and return content."""
    row = conn.execute(
        """
        SELECT id, sender_name, category, prayer_location, visibility, doa_content, payload_encrypted,
               key_hash, status, expires_at
        FROM doa
        WHERE id = ?
        """,
        (doa_id.strip(),),
    ).fetchone()
    if row is None:
        raise DoaNotFoundError("Rekod doa tidak ditemui.")
    if row["status"] == "completed":
        raise AuthorizationError("Doa ini telah selesai dibaca.")
    if row["expires_at"] <= _iso(_utc_now()):
        raise AuthorizationError("Rekod doa ini telah tamat tempoh.")

    cleaned_key = (secret_key or "").strip()
    row_visibility = row["visibility"] or "private"
    if not cleaned_key:
        if row_visibility != "public":
            raise AuthorizationError("Secret Key wajib diisi untuk membuka doa private.")
        if (
            not row["sender_name"]
            or row["sender_name"] == "[Tersulit]"
            or not row["doa_content"]
            or row["doa_content"] == "[Tersulit]"
        ):
            raise AuthorizationError("Doa terbuka ini memerlukan Secret Key daripada pos pengirim.")
    elif not verify_secret_key(cleaned_key, row["key_hash"]):
        raise AuthorizationError("Secret Key tidak sah.")

    sender_name = row["sender_name"]
    doa_content = row["doa_content"]
    if cleaned_key and row["payload_encrypted"] and (sender_name == "[Tersulit]" or doa_content == "[Tersulit]"):
        decrypted_payload = decrypt_doa_payload(row["payload_encrypted"], cleaned_key, row["id"])
        sender_name = decrypted_payload["sender_name"] or sender_name
        doa_content = decrypted_payload["doa_content"] or doa_content

    now_iso = _iso(_utc_now())
    conn.execute(
        """
        UPDATE doa
        SET status = 'authorized', authorized_at = COALESCE(authorized_at, ?)
        WHERE id = ?
        """,
        (now_iso, row["id"]),
    )
    return {
        "id": row["id"],
        "sender_name": sender_name,
        "category": row["category"],
        "prayer_location": row["prayer_location"] or "Makkah",
        "visibility": row_visibility,
        "doa_content": doa_content,
        "status": "authorized",
        "authorized_at": now_iso,
    }


def complete_doa(
    conn: sqlite3.Connection,
    doa_id: str,
    secret_key: str = "",
) -> dict[str, str]:
    """Mark a doa as completed after verifying Secret Key (or directly for public doa)."""
    row = conn.execute(
        "SELECT id, visibility, key_hash, status, read_at FROM doa WHERE id = ?",
        (doa_id.strip(),),
    ).fetchone()
    if row is None:
        raise DoaNotFoundError("Rekod doa tidak ditemui.")
    cleaned_key = (secret_key or "").strip()
    is_public_without_key = (row["visibility"] or "private") == "public" and not cleaned_key
    if not is_public_without_key and not verify_secret_key(cleaned_key, row["key_hash"]):
        raise AuthorizationError("Secret Key tidak sah.")

    now_iso = _iso(_utc_now())
    cur = conn.execute(
        """
        UPDATE doa
        SET status = 'completed',
            authorized_at = COALESCE(authorized_at, ?),
            read_at = COALESCE(read_at, ?)
        WHERE id = ? AND status != 'completed'
        """,
        (now_iso, now_iso, row["id"]),
    )
    if (cur.rowcount or 0) > 0:
        conn.execute(
            """
            INSERT INTO doa_stats (id, total_submitted, total_completed, updated_at)
            VALUES (1, 0, 1, ?)
            ON CONFLICT(id) DO UPDATE SET
                total_completed = total_completed + 1,
                updated_at = excluded.updated_at
            """,
            (now_iso,),
        )
    return {"id": row["id"], "status": "completed", "read_at": row["read_at"] or now_iso}


def get_doa_stats(conn: sqlite3.Connection) -> dict[str, int]:
    """Return pending count from active doa rows and cumulative totals from doa_stats."""
    now_iso = _iso(_utc_now())
    pending_count = int(
        conn.execute(
            "SELECT COUNT(*) FROM doa WHERE status IN ('pending', 'authorized') AND expires_at > ?",
            (now_iso,),
        ).fetchone()[0]
    )
    stats_row = conn.execute(
        "SELECT total_submitted, total_completed FROM doa_stats WHERE id = 1"
    ).fetchone()
    return {
        "pending_count": pending_count,
        "completed_count": int(stats_row["total_completed"]) if stats_row else 0,
        "total_submitted": int(stats_row["total_submitted"]) if stats_row else 0,
    }


def update_doa_status_admin(
    conn: sqlite3.Connection,
    doa_id: str,
    new_status: str,
) -> dict[str, str]:
    """Authorized administrative status update."""
    if new_status not in VALID_STATUSES:
        raise ValidationError(f"Status tidak sah: {new_status}")
    cur = conn.execute(
        "UPDATE doa SET status = ? WHERE id = ?",
        (new_status, doa_id.strip()),
    )
    if cur.rowcount == 0:
        raise DoaNotFoundError("Rekod doa tidak ditemui.")
    return {"id": doa_id.strip(), "status": new_status}


def maintain_database(
    conn: sqlite3.Connection,
    completed_retention_days: int = 7,
) -> dict[str, int]:
    """Delete expired pending/authorized records and old completed records."""
    now = _utc_now()
    expired_cur = conn.execute(
        "DELETE FROM doa WHERE expires_at <= ?",
        (_iso(now),),
    )
    completed_cutoff = _iso(now - timedelta(days=max(0, completed_retention_days)))
    completed_cur = conn.execute(
        "DELETE FROM doa WHERE status = 'completed' AND read_at IS NOT NULL AND read_at <= ?",
        (completed_cutoff,),
    )
    return {
        "deleted_expired": int(expired_cur.rowcount or 0),
        "deleted_completed": int(completed_cur.rowcount or 0),
    }


def _write_json_output(data: Any, output_file: Path | None) -> None:
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    if output_file is not None:
        output_file.parent.mkdir(parents=True, exist_ok=True)
        output_file.write_text(payload + "\n", encoding="utf-8")
    else:
        print(payload)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Kirim Doa backend CLI")
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_ENC_DB_PATH,
        help="Path to encrypted database (default: doa.db.enc)",
    )
    parser.add_argument(
        "--output-file",
        type=Path,
        default=None,
        help="Write JSON result to a protected file instead of stdout",
    )
    parser.add_argument(
        "--feed-file",
        type=Path,
        default=None,
        help="Optional path to export sanitized pending doa JSON feed (e.g. data/pending-doa.json)",
    )
    parser.add_argument(
        "--feed-limit",
        type=int,
        default=DEFAULT_FEED_LIMIT,
        help="Maximum pending records to export in feed (default: 5)",
    )

    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Initialize encrypted database")
    p_init.add_argument("--overwrite", action="store_true")

    p_submit = sub.add_parser("submit", help="Submit a new doa")
    p_submit.add_argument("--name", required=True)
    p_submit.add_argument("--phone", required=True)
    p_submit.add_argument("--content", required=True)
    p_submit.add_argument("--category", default="Umum")
    p_submit.add_argument("--location", default="Makkah")
    p_submit.add_argument("--visibility", default="private")
    p_submit.add_argument("--id", dest="doa_id", default=None)
    p_submit.add_argument("--key-hash", default=None)
    p_submit.add_argument("--payload-encrypted", default=None)

    sub.add_parser("request", help="Request one pending doa")

    sub.add_parser("export-feed", help="Export sanitized pending doa feed JSON")

    p_unlock = sub.add_parser("unlock", help="Unlock a doa with Secret Key")
    p_unlock.add_argument("--id", required=True)
    p_unlock.add_argument("--key", required=True)

    p_complete = sub.add_parser("complete", help="Mark a doa as completed")
    p_complete.add_argument("--id", required=True)
    p_complete.add_argument("--key", required=True)

    p_maintain = sub.add_parser("maintain", help="Run retention cleanup and integrity check")
    p_maintain.add_argument("--completed-days", type=int, default=7)

    sub.add_parser("verify", help="Verify encrypted database integrity")

    args = parser.parse_args(argv)

    def _maybe_export_feed(conn: sqlite3.Connection, key_bytes: bytes) -> None:
        if args.feed_file is not None:
            export_pending_feed(
                conn,
                key_bytes,
                output_path=args.feed_file,
                limit=args.feed_limit,
            )

    if args.command == "init":
        initialize_database(enc_path=args.db, overwrite=args.overwrite)
        if args.feed_file is not None:
            key = load_key()
            with encrypted_db_session(enc_path=args.db, read_only=True) as conn:
                _maybe_export_feed(conn, key)
        _write_json_output({"status": "initialized", "db": str(args.db)}, args.output_file)
        return 0

    if args.command == "verify":
        stats = verify_encrypted_database(enc_path=args.db)
        _write_json_output(stats, args.output_file)
        return 0

    if args.command == "export-feed":
        key = load_key()
        feed_target = args.feed_file or DEFAULT_FEED_PATH
        with encrypted_db_session(enc_path=args.db, read_only=True) as conn:
            feed = export_pending_feed(
                conn,
                key,
                output_path=feed_target,
                limit=args.feed_limit,
            )
        _write_json_output(
            {
                "status": "exported",
                "feed_file": str(feed_target),
                "total_pending": feed["total_pending"],
                "exported_items": len(feed["items"]),
            },
            args.output_file,
        )
        return 0

    if args.command == "submit":
        key = load_key()
        with encrypted_db_session(enc_path=args.db) as conn:
            res = submit_doa(
                conn,
                key,
                sender_name=args.name,
                sender_phone=args.phone,
                doa_content=args.content,
                category=args.category,
                doa_id=args.doa_id or None,
                key_hash=args.key_hash or None,
                payload_encrypted=args.payload_encrypted or None,
                prayer_location=args.location,
                visibility=args.visibility,
            )
            _maybe_export_feed(conn, key)
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "request":
        key = load_key()
        with encrypted_db_session(enc_path=args.db, read_only=True) as conn:
            res = request_pending_doa(conn, key, include_whatsapp_url=True)
        _write_json_output({"doa": res}, args.output_file)
        return 0

    if args.command == "unlock":
        key = load_key() if args.feed_file is not None else b""
        with encrypted_db_session(enc_path=args.db) as conn:
            res = unlock_doa(conn, doa_id=args.id, secret_key=args.key)
            if args.feed_file is not None:
                _maybe_export_feed(conn, key)
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "complete":
        key = load_key() if args.feed_file is not None else b""
        with encrypted_db_session(enc_path=args.db) as conn:
            res = complete_doa(conn, doa_id=args.id, secret_key=args.key)
            if args.feed_file is not None:
                _maybe_export_feed(conn, key)
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "maintain":
        key = load_key() if args.feed_file is not None else b""
        with encrypted_db_session(enc_path=args.db) as conn:
            cleanup = maintain_database(conn, completed_retention_days=args.completed_days)
            if args.feed_file is not None:
                _maybe_export_feed(conn, key)
        stats = verify_encrypted_database(enc_path=args.db)
        _write_json_output({**cleanup, **stats}, args.output_file)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
