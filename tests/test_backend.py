"""Unit and integration tests for Kirim Doa backend."""

from __future__ import annotations

import base64
import os
import secrets
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from backend.database import (
    encrypted_db_session,
    initialize_database,
    verify_encrypted_database,
)
from backend.doa_service import (
    AuthorizationError,
    ValidationError,
    complete_doa,
    maintain_database,
    request_pending_doa,
    submit_doa,
    unlock_doa,
    validate_malaysian_phone,
)
from backend.encryption import (
    EncryptionError,
    decrypt_bytes,
    decrypt_text,
    encrypt_bytes,
    encrypt_text,
    generate_secret_key,
    hash_secret_key,
    load_key,
    verify_secret_key,
)


class EncryptionTests(unittest.TestCase):
    def test_load_key_formats(self) -> None:
        raw = secrets.token_bytes(32)
        self.assertEqual(load_key(raw.hex()), raw)
        self.assertEqual(load_key(base64.b64encode(raw).decode("ascii")), raw)
        self.assertEqual(len(load_key("passphrase-yang-cukup-panjang-123")), 32)
        with self.assertRaises(EncryptionError):
            load_key("short")
        with self.assertRaises(EncryptionError):
            load_key("")

    def test_aes_gcm_roundtrip_and_tamper_rejection(self) -> None:
        key = secrets.token_bytes(32)
        blob = encrypt_bytes(b"salam-baitullah", key, aad=b"ctx")
        self.assertEqual(decrypt_bytes(blob, key, aad=b"ctx"), b"salam-baitullah")

        # Tamper with ciphertext
        tampered = bytearray(blob)
        tampered[-1] ^= 0xFF
        with self.assertRaises(EncryptionError):
            decrypt_bytes(bytes(tampered), key, aad=b"ctx")

        # Wrong key
        other_key = secrets.token_bytes(32)
        with self.assertRaises(EncryptionError):
            decrypt_bytes(blob, other_key, aad=b"ctx")

        # Wrong AAD
        with self.assertRaises(EncryptionError):
            decrypt_bytes(blob, key, aad=b"wrong")

    def test_text_encryption_and_secret_key_hashing(self) -> None:
        key = secrets.token_bytes(32)
        token = encrypt_text("60123456789", key, aad=b"id-1")
        self.assertEqual(decrypt_text(token, key, aad=b"id-1"), "60123456789")

        sk = generate_secret_key()
        self.assertRegex(sk, r"^KRD-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$")
        digest = hash_secret_key(sk)
        self.assertTrue(verify_secret_key(sk.lower(), digest))
        self.assertFalse(verify_secret_key("KRD-WRONG-KEY1", digest))


class DatabaseAndServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.enc_path = Path(self.tmp_dir.name) / "doa.db.enc"
        self.key_hex = secrets.token_bytes(32).hex()
        os.environ["DOA_ENCRYPTION_KEY"] = self.key_hex
        initialize_database(enc_path=self.enc_path)

    def tearDown(self) -> None:
        os.environ.pop("DOA_ENCRYPTION_KEY", None)
        self.tmp_dir.cleanup()

    def test_phone_validation(self) -> None:
        self.assertEqual(validate_malaysian_phone("012-345 6789"), "60123456789")
        self.assertEqual(validate_malaysian_phone("+60198765432"), "60198765432")
        with self.assertRaises(ValidationError):
            validate_malaysian_phone("0312345678")

    def test_full_doa_lifecycle_and_privacy(self) -> None:
        key = load_key()
        with encrypted_db_session(enc_path=self.enc_path) as conn:
            sub1 = submit_doa(
                conn,
                key,
                sender_name="Aminah",
                sender_phone="0123456789",
                doa_content="Mohon kesihatan ibu bapa.",
                category="Keluarga",
            )
            sub2 = submit_doa(
                conn,
                key,
                sender_name="Aminah",
                sender_phone="0123456789",
                doa_content="Mohon kesihatan ibu bapa.",
                category="Keluarga",
            )
            self.assertNotEqual(sub1["id"], sub2["id"])
            self.assertNotEqual(sub1["secret_key"], sub2["secret_key"])

            pending = request_pending_doa(conn, key)
            self.assertIsNotNone(pending)
            self.assertEqual(pending["id"], sub1["id"])
            self.assertNotIn("doa_content", pending)
            self.assertNotIn("sender_name", pending)
            self.assertTrue(pending["whatsapp_url"].startswith("https://wa.me/60123456789?text="))

            with self.assertRaises(AuthorizationError):
                unlock_doa(conn, sub1["id"], "KRD-0000-0000")

            unlocked = unlock_doa(conn, sub1["id"], sub1["secret_key"])
            self.assertEqual(unlocked["status"], "authorized")
            self.assertEqual(unlocked["doa_content"], "Mohon kesihatan ibu bapa.")

            completed = complete_doa(conn, sub1["id"], sub1["secret_key"])
            self.assertEqual(completed["status"], "completed")

        stats = verify_encrypted_database(enc_path=self.enc_path)
        self.assertEqual(stats["integrity"], "ok")
        self.assertEqual(stats["total_doa"], 2)
        self.assertEqual(stats["pending_doa"], 1)
        self.assertEqual(stats["completed_doa"], 1)

    def test_database_corruption_rejected(self) -> None:
        data = bytearray(self.enc_path.read_bytes())
        data[20] ^= 0xFF
        self.enc_path.write_bytes(bytes(data))
        with self.assertRaises(EncryptionError):
            verify_encrypted_database(enc_path=self.enc_path)

    def test_expired_and_completed_cleanup(self) -> None:
        key = load_key()
        with encrypted_db_session(enc_path=self.enc_path) as conn:
            sub = submit_doa(
                conn,
                key,
                sender_name="Zaid",
                sender_phone="0139998888",
                doa_content="Doa ringkas",
            )
            past = (datetime.now(timezone.utc) - timedelta(days=10)).isoformat()
            conn.execute("UPDATE doa SET expires_at = ? WHERE id = ?", (past, sub["id"]))
            res = maintain_database(conn, completed_retention_days=7)
            self.assertEqual(res["deleted_expired"], 1)


if __name__ == "__main__":
    unittest.main()
