"""Local/self-hosted HTTP API + static server backed by encrypted SQLite3 (doa.db.enc)."""

from __future__ import annotations

import argparse
import json
import threading
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from backend.database import DEFAULT_ENC_DB_PATH, encrypted_db_session, initialize_database
from backend.doa_service import (
    DEFAULT_FEED_LIMIT,
    DEFAULT_FEED_PATH,
    DEFAULT_PUBLIC_FEED_LIMIT,
    AuthorizationError,
    DoaNotFoundError,
    ValidationError,
    complete_doa,
    export_pending_feed,
    get_doa_stats,
    list_pending_doa_feed,
    submit_doa,
    unlock_doa,
)
from backend.encryption import EncryptionError, load_key

_DB_LOCK = threading.Lock()
_ROOT_DIR = Path(__file__).resolve().parent.parent


class KirimDoaRequestHandler(SimpleHTTPRequestHandler):
    """Serve static PWA assets and encrypted SQLite API endpoints."""

    enc_db_path: Path = DEFAULT_ENC_DB_PATH
    feed_path: Path = DEFAULT_FEED_PATH

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(_ROOT_DIR), **kwargs)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > 65536:
            raise ValidationError("Saiz permintaan JSON tidak sah.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("Format JSON tidak sah.") from exc
        if not isinstance(data, dict):
            raise ValidationError("Payload JSON mesti berbentuk objek.")
        return data

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "db_exists": self.enc_db_path.exists(),
                },
            )
            return

        if parsed.path == "/api/stats":
            try:
                with _DB_LOCK:
                    if not self.enc_db_path.exists():
                        initialize_database(enc_path=self.enc_db_path)
                    with encrypted_db_session(enc_path=self.enc_db_path, read_only=True) as conn:
                        stats = get_doa_stats(conn)
                self._send_json(HTTPStatus.OK, stats)
            except EncryptionError as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        if parsed.path == "/api/pending":
            try:
                query = parse_qs(parsed.query)
                location = query.get("location", [None])[0]
                visibility = query.get("visibility", [None])[0]
                limit = (
                    DEFAULT_PUBLIC_FEED_LIMIT
                    if (visibility or "").strip().lower() in ("public", "terbuka")
                    else DEFAULT_FEED_LIMIT
                )
                key = load_key()
                with _DB_LOCK:
                    if not self.enc_db_path.exists():
                        initialize_database(enc_path=self.enc_db_path)
                    with encrypted_db_session(enc_path=self.enc_db_path, read_only=True) as conn:
                        feed = list_pending_doa_feed(
                            conn,
                            key,
                            limit=limit,
                            prayer_location=location,
                            visibility=visibility,
                        )
                self._send_json(HTTPStatus.OK, feed)
            except ValidationError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except EncryptionError as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path not in ("/api/submit", "/api/unlock", "/api/complete"):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint tidak ditemui."})
            return

        try:
            body = self._read_json_body()
            key = load_key()
            with _DB_LOCK:
                if not self.enc_db_path.exists():
                    initialize_database(enc_path=self.enc_db_path)

                with encrypted_db_session(enc_path=self.enc_db_path) as conn:
                    if parsed.path == "/api/submit":
                        result = submit_doa(
                            conn,
                            key,
                            sender_name=str(body.get("sender_name", "")),
                            sender_phone=str(body.get("sender_phone", "")),
                            doa_content=str(body.get("doa_content", "")),
                            category=str(body.get("category", "Umum")),
                            doa_id=body.get("id") or None,
                            key_hash=body.get("key_hash") or None,
                            payload_encrypted=body.get("payload_encrypted") or None,
                            prayer_location=str(body.get("prayer_location", "Makkah")),
                            visibility=str(body.get("visibility", "private")),
                        )
                    elif parsed.path == "/api/unlock":
                        result = unlock_doa(
                            conn,
                            doa_id=str(body.get("doa_id", "")),
                            secret_key=str(body.get("secret_key", "")),
                        )
                    else:
                        result = complete_doa(
                            conn,
                            doa_id=str(body.get("doa_id", "")),
                            secret_key=str(body.get("secret_key", "")),
                        )
                    export_pending_feed(conn, key, output_path=self.feed_path, limit=5)

            self._send_json(HTTPStatus.OK, result)
        except ValidationError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except DoaNotFoundError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
        except AuthorizationError as exc:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
        except EncryptionError as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress logging request bodies or sensitive query details; keep concise request path only.
        path = urlparse(self.path).path
        print(f"[kirim-doa-server] {self.command} {path}")


def run_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    enc_db_path: Path = DEFAULT_ENC_DB_PATH,
    feed_path: Path = DEFAULT_FEED_PATH,
) -> None:
    """Start the local HTTP server backed by doa.db.enc."""
    load_key()  # Fail fast if DOA_ENCRYPTION_KEY is not configured.
    KirimDoaRequestHandler.enc_db_path = enc_db_path
    KirimDoaRequestHandler.feed_path = feed_path
    server = ThreadingHTTPServer((host, port), KirimDoaRequestHandler)
    print(f"Kirim Doa server listening on http://{host}:{port}")
    try:
        server.serve_forever()
    finally:
        server.server_close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Kirim Doa HTTP server with doa.db.enc")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--db", type=Path, default=DEFAULT_ENC_DB_PATH)
    parser.add_argument("--feed-file", type=Path, default=DEFAULT_FEED_PATH)
    args = parser.parse_args(argv)
    run_server(host=args.host, port=args.port, enc_db_path=args.db, feed_path=args.feed_file)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
