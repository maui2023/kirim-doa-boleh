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
    decrypt_text,
    encrypt_text,
    generate_secret_key,
    hash_secret_key,
    load_key,
    verify_secret_key,
)

MAX_NAME_LENGTH = 100
MAX_CATEGORY_LENGTH = 60
MAX_DOA_LENGTH = 2000
DEFAULT_RETENTION_DAYS = 30
VALID_STATUSES = ("pending", "authorized", "completed")

# Malaysian mobile number: 01x-xxxxxxx(x) or +601x... or 601x...
_MY_PHONE_RE = re.compile(r"^601[0-9]{8,9}$")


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
) -> dict[str, str]:
    """Insert a new pending doa and return its ID and one-time Secret Key."""
    name, phone, content, cat = validate_doa_submission(
        sender_name, sender_phone, doa_content, category
    )
    doa_id = str(uuid.uuid4())
    secret_key = generate_secret_key()
    key_hash = hash_secret_key(secret_key)
    phone_encrypted = encrypt_text(phone, key, aad=doa_id.encode("utf-8"))

    now = _utc_now()
    expires = now + timedelta(days=max(1, retention_days))

    conn.execute(
        """
        INSERT INTO doa (
            id, sender_name, sender_phone_encrypted, category, doa_content,
            key_hash, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        """,
        (doa_id, name, phone_encrypted, cat, content, key_hash, _iso(now), _iso(expires)),
    )
    return {
        "id": doa_id,
        "secret_key": secret_key,
        "status": "pending",
        "created_at": _iso(now),
    }


def build_whatsapp_request_url(phone: str, doa_id: str) -> str:
    """Build a WhatsApp click-to-chat URL with prefilled authorization request."""
    message = (
        "Assalamualaikum. Saya berada di Masjidil Haram dan ingin memohon keizinan "
        f"untuk membacakan doa kiriman anda (Rujukan: {doa_id[:8].upper()}). "
        "Sila balas dengan Secret Key anda jika bersetuju. Terima kasih."
    )
    return f"https://wa.me/{phone}?text={quote(message, safe='')}"


def request_pending_doa(
    conn: sqlite3.Connection,
    key: bytes,
    include_whatsapp_url: bool = True,
) -> dict[str, Any] | None:
    """Select one eligible pending non-expired doa without exposing sender identity or content."""
    now_iso = _iso(_utc_now())
    row = conn.execute(
        """
        SELECT id, sender_phone_encrypted, category, status, created_at
        FROM doa
        WHERE status = 'pending' AND expires_at > ?
        ORDER BY created_at ASC
        LIMIT 1
        """,
        (now_iso,),
    ).fetchone()
    if row is None:
        return None

    result: dict[str, Any] = {
        "id": row["id"],
        "category": row["category"],
        "status": row["status"],
        "created_at": row["created_at"],
    }
    if include_whatsapp_url:
        phone = decrypt_text(
            row["sender_phone_encrypted"], key, aad=row["id"].encode("utf-8")
        )
        result["whatsapp_url"] = build_whatsapp_request_url(phone, row["id"])
    return result


def unlock_doa(
    conn: sqlite3.Connection,
    doa_id: str,
    secret_key: str,
) -> dict[str, str]:
    """Verify Secret Key hash, mark doa as authorized, and return prayer content."""
    row = conn.execute(
        """
        SELECT id, sender_name, category, doa_content, key_hash, status, expires_at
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
    if not verify_secret_key(secret_key, row["key_hash"]):
        raise AuthorizationError("Secret Key tidak sah.")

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
        "sender_name": row["sender_name"],
        "category": row["category"],
        "doa_content": row["doa_content"],
        "status": "authorized",
        "authorized_at": now_iso,
    }


def complete_doa(
    conn: sqlite3.Connection,
    doa_id: str,
    secret_key: str,
) -> dict[str, str]:
    """Mark an authorized doa as completed after verifying Secret Key."""
    row = conn.execute(
        "SELECT id, key_hash, status FROM doa WHERE id = ?",
        (doa_id.strip(),),
    ).fetchone()
    if row is None:
        raise DoaNotFoundError("Rekod doa tidak ditemui.")
    if not verify_secret_key(secret_key, row["key_hash"]):
        raise AuthorizationError("Secret Key tidak sah.")
    if row["status"] == "pending":
        raise AuthorizationError("Doa perlu dibuka terlebih dahulu sebelum ditanda selesai.")

    now_iso = _iso(_utc_now())
    conn.execute(
        """
        UPDATE doa
        SET status = 'completed', read_at = COALESCE(read_at, ?)
        WHERE id = ?
        """,
        (now_iso, row["id"]),
    )
    return {"id": row["id"], "status": "completed", "read_at": now_iso}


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

    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Initialize encrypted database")
    p_init.add_argument("--overwrite", action="store_true")

    p_submit = sub.add_parser("submit", help="Submit a new doa")
    p_submit.add_argument("--name", required=True)
    p_submit.add_argument("--phone", required=True)
    p_submit.add_argument("--content", required=True)
    p_submit.add_argument("--category", default="Umum")

    sub.add_parser("request", help="Request one pending doa")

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

    if args.command == "init":
        initialize_database(enc_path=args.db, overwrite=args.overwrite)
        _write_json_output({"status": "initialized", "db": str(args.db)}, args.output_file)
        return 0

    if args.command == "verify":
        stats = verify_encrypted_database(enc_path=args.db)
        _write_json_output(stats, args.output_file)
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
            )
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "request":
        key = load_key()
        with encrypted_db_session(enc_path=args.db, read_only=True) as conn:
            res = request_pending_doa(conn, key, include_whatsapp_url=True)
        _write_json_output({"doa": res}, args.output_file)
        return 0

    if args.command == "unlock":
        with encrypted_db_session(enc_path=args.db) as conn:
            res = unlock_doa(conn, doa_id=args.id, secret_key=args.key)
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "complete":
        with encrypted_db_session(enc_path=args.db) as conn:
            res = complete_doa(conn, doa_id=args.id, secret_key=args.key)
        _write_json_output(res, args.output_file)
        return 0

    if args.command == "maintain":
        with encrypted_db_session(enc_path=args.db) as conn:
            cleanup = maintain_database(conn, completed_retention_days=args.completed_days)
        stats = verify_encrypted_database(enc_path=args.db)
        _write_json_output({**cleanup, **stats}, args.output_file)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
