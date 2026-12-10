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
    DEFAULT_RETENTION_DAYS,
    AuthorizationError,
    ValidationError,
    complete_doa,
    export_pending_feed,
    get_doa_stats,
    list_pending_doa_feed,
    maintain_database,
    request_pending_doa,
    submit_doa,
    unlock_doa,
    validate_malaysian_phone,
)
from backend.encryption import (
    EncryptionError,
    decrypt_bytes,
    decrypt_doa_payload,
    decrypt_text,
    encrypt_bytes,
    encrypt_doa_payload,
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

    def test_expired_and_completed_cleanup_preserves_stats(self) -> None:
        self.assertEqual(DEFAULT_RETENTION_DAYS, 90)
        key = load_key()
        with encrypted_db_session(enc_path=self.enc_path) as conn:
            sub1 = submit_doa(
                conn,
                key,
                sender_name="Zaid",
                sender_phone="0139998888",
                doa_content="Doa ringkas 1",
            )
            sub2 = submit_doa(
                conn,
                key,
                sender_name="Amin",
                sender_phone="0139998889",
                doa_content="Doa ringkas 2",
            )
            row1 = conn.execute(
                "SELECT created_at, expires_at FROM doa WHERE id = ?",
                (sub1["id"],),
            ).fetchone()
            delta_days = (
                datetime.fromisoformat(row1["expires_at"]) - datetime.fromisoformat(row1["created_at"])
            ).days
            self.assertEqual(delta_days, 90)

            complete_doa(conn, sub2["id"], sub2["secret_key"])
            # Repeated complete must not double-count total_completed
            complete_doa(conn, sub2["id"], sub2["secret_key"])

            past = (datetime.now(timezone.utc) - timedelta(days=10)).isoformat()
            conn.execute("UPDATE doa SET expires_at = ? WHERE id = ?", (past, sub1["id"]))
            conn.execute("UPDATE doa SET read_at = ? WHERE id = ?", (past, sub2["id"]))

            res = maintain_database(conn, completed_retention_days=7)
            self.assertEqual(res["deleted_expired"], 1)
            self.assertEqual(res["deleted_completed"], 1)

            stats = get_doa_stats(conn)
            self.assertEqual(stats["pending_count"], 0)
            self.assertEqual(stats["completed_count"], 1)
            self.assertEqual(stats["total_submitted"], 2)

    def test_payload_encryption_and_feed_export(self) -> None:
        import json
        import uuid

        key = load_key()
        feed_path = Path(self.tmp_dir.name) / "data" / "pending-doa.json"

        with encrypted_db_session(enc_path=self.enc_path) as conn:
            created_ids = []
            for idx in range(6):
                res = submit_doa(
                    conn,
                    key,
                    sender_name=f"Pengirim {idx}",
                    sender_phone=f"012345678{idx}",
                    doa_content=f"Kandungan doa rahsia {idx}",
                    category="Keluarga",
                )
                created_ids.append(res)

            # Also test client-side pre-encrypted submission
            client_id = str(uuid.uuid4())
            client_key = generate_secret_key()
            client_hash = hash_secret_key(client_key)
            client_payload = encrypt_doa_payload(
                "Hafiz", "Doa khas dari pelayar", client_key, client_id
            )
            submit_doa(
                conn,
                key,
                sender_name="[Tersulit]",
                sender_phone="0198765432",
                doa_content="[Tersulit]",
                category="Rezeki",
                doa_id=client_id,
                key_hash=client_hash,
                payload_encrypted=client_payload,
            )

            feed = export_pending_feed(conn, key, output_path=feed_path, limit=5)
            self.assertEqual(feed["total_pending"], 7)
            self.assertEqual(len(feed["items"]), 5)

            written = json.loads(feed_path.read_text(encoding="utf-8"))
            self.assertEqual(len(written["items"]), 5)
            self.assertEqual(
                [item["id"] for item in written["items"]],
                [item["id"] for item in created_ids[:5]],
            )

            oldest = written["items"][0]
            self.assertEqual(oldest["id"], created_ids[0]["id"])
            self.assertEqual(oldest["sender_phone_display"], "+6012-345 6780")
            self.assertTrue(oldest["whatsapp_url"].startswith("https://wa.me/60123456780?text="))
            self.assertNotIn("sender_name", oldest)
            self.assertNotIn("doa_content", oldest)
            self.assertNotIn("key_hash", oldest)

            decrypted = decrypt_doa_payload(
                oldest["payload_encrypted"], created_ids[0]["secret_key"], created_ids[0]["id"]
            )
            self.assertEqual(decrypted["sender_name"], "Pengirim 0")
            self.assertEqual(decrypted["doa_content"], "Kandungan doa rahsia 0")
            with self.assertRaises(EncryptionError):
                decrypt_doa_payload(oldest["payload_encrypted"], "KRD-WRONG-KEY1", created_ids[0]["id"])

            # Complete two earliest items so client-encrypted item enters the 5-item FIFO feed
            complete_doa(conn, created_ids[0]["id"], created_ids[0]["secret_key"])
            complete_doa(conn, created_ids[1]["id"], created_ids[1]["secret_key"])
            feed_after = export_pending_feed(conn, key, output_path=feed_path, limit=5)
            self.assertEqual(feed_after["total_pending"], 5)
            self.assertEqual(feed_after["items"][0]["id"], created_ids[2]["id"])
            client_item = next(item for item in feed_after["items"] if item["id"] == client_id)
            decrypted_client = decrypt_doa_payload(client_item["payload_encrypted"], client_key, client_id)
            self.assertEqual(decrypted_client["sender_name"], "Hafiz")
            self.assertEqual(decrypted_client["doa_content"], "Doa khas dari pelayar")

    def test_http_server_real_db_roundtrip(self) -> None:
        import json
        import threading
        from http.server import ThreadingHTTPServer
        from urllib.request import Request, urlopen

        from backend.server import KirimDoaRequestHandler

        feed_path = Path(self.tmp_dir.name) / "data" / "pending-doa.json"
        handler_cls = type(
            "TestHandler",
            (KirimDoaRequestHandler,),
            {"enc_db_path": self.enc_path, "feed_path": feed_path},
        )

        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with urlopen(f"http://127.0.0.1:{port}/api/health") as resp:
                health = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(health["ok"])

            req = Request(
                f"http://127.0.0.1:{port}/api/submit",
                data=json.dumps({
                    "sender_name": "Aisyah",
                    "sender_phone": "0123456789",
                    "category": "Kesihatan",
                    "doa_content": "Semoga diberi kesihatan yang baik."
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req) as resp:
                sub = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(sub["status"], "pending")
                self.assertIn("secret_key", sub)

            with urlopen(f"http://127.0.0.1:{port}/api/pending") as resp:
                pending_feed = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(pending_feed["total_pending"], 1)
                self.assertEqual(pending_feed["items"][0]["id"], sub["id"])

            req_complete = Request(
                f"http://127.0.0.1:{port}/api/complete",
                data=json.dumps({
                    "doa_id": sub["id"],
                    "secret_key": sub["secret_key"],
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req_complete) as resp:
                done = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(done["status"], "completed")

            with urlopen(f"http://127.0.0.1:{port}/api/pending") as resp:
                pending_after = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(pending_after["total_pending"], 0)
        finally:
            server.shutdown()
            server.server_close()

    def test_prayer_location_and_visibility_filtering(self) -> None:
        key = load_key()
        with encrypted_db_session(enc_path=self.enc_path) as conn:
            d_makkah = submit_doa(
                conn,
                key,
                sender_name="Farah",
                sender_phone="0123456789",
                doa_content="Doa di Makkah.",
                prayer_location="Makkah",
                visibility="private",
            )
            d_madinah = submit_doa(
                conn,
                key,
                sender_name="Hakim",
                sender_phone="0133456789",
                doa_content="Doa di Madinah.",
                prayer_location="Madinah",
                visibility="public",
            )
            self.assertEqual(d_makkah["prayer_location"], "Makkah")
            self.assertEqual(d_makkah["visibility"], "private")
            self.assertIn("secret_key", d_makkah)
            self.assertEqual(d_madinah["prayer_location"], "Madinah")
            self.assertEqual(d_madinah["visibility"], "public")
            self.assertNotIn("secret_key", d_madinah)

            with self.assertRaises(ValidationError):
                submit_doa(
                    conn,
                    key,
                    sender_name="X",
                    sender_phone="0123456789",
                    doa_content="Test",
                    prayer_location="Jeddah",
                )

            makkah_feed = list_pending_doa_feed(conn, key, prayer_location="Makkah")
            self.assertEqual(makkah_feed["total_pending"], 1)
            self.assertEqual(makkah_feed["items"][0]["id"], d_makkah["id"])
            self.assertIn("Masjidil%20Haram", makkah_feed["items"][0]["whatsapp_url"])

            madinah_feed = list_pending_doa_feed(conn, key, prayer_location="Madinah")
            self.assertEqual(madinah_feed["total_pending"], 1)
            self.assertEqual(madinah_feed["items"][0]["id"], d_madinah["id"])
            self.assertIn("Masjid%20Nabawi", madinah_feed["items"][0]["whatsapp_url"])
            self.assertTrue(madinah_feed["items"][0]["can_open_without_key"])

            # Filter visibility='public' across all locations
            all_public = list_pending_doa_feed(
                conn, key, prayer_location="all", visibility="public"
            )
            self.assertEqual(all_public["total_pending"], 1)
            self.assertEqual(all_public["public_pending_count"], 1)
            self.assertEqual(all_public["items"][0]["id"], d_madinah["id"])

            # Private doa still requires Secret Key
            with self.assertRaises(AuthorizationError):
                unlock_doa(conn, d_makkah["id"], "")
            with self.assertRaises(AuthorizationError):
                complete_doa(conn, d_makkah["id"], "")

            # Public doa opens and completes without Secret Key
            unlocked_public = unlock_doa(conn, d_madinah["id"], "")
            self.assertEqual(unlocked_public["sender_name"], "Hakim")
            self.assertEqual(unlocked_public["doa_content"], "Doa di Madinah.")
            self.assertEqual(unlocked_public["visibility"], "public")

            completed_public = complete_doa(conn, d_madinah["id"], "")
            self.assertEqual(completed_public["status"], "completed")


if __name__ == "__main__":
    unittest.main()
