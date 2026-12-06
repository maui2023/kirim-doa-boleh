"""AES-256-GCM encryption and Secret Key utilities for Kirim Doa."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ENV_KEY_NAME = "DOA_ENCRYPTION_KEY"
FORMAT_VERSION = b"KRD1"  # 4-byte version header
NONCE_SIZE = 12  # 96-bit nonce for AES-GCM
KEY_SIZE = 32  # 256-bit key
MIN_PASSPHRASE_LENGTH = 16

# Unambiguous uppercase alphanumeric alphabet (excludes 0, O, 1, I)
_SECRET_KEY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


class EncryptionError(Exception):
    """Raised when encryption, decryption, or key loading fails."""


def load_key(key_str: str | None = None) -> bytes:
    """Load and normalize a 256-bit encryption key from argument or environment.

    Supports:
    - 64-character hex string (32 bytes)
    - Standard or URL-safe base64 encoding of 32 bytes
    - Passphrase strings of at least 16 characters (domain-separated SHA-256)
    """
    raw = key_str if key_str is not None else os.environ.get(ENV_KEY_NAME, "")
    raw = raw.strip()
    if not raw:
        raise EncryptionError(
            f"Encryption key is missing. Set the {ENV_KEY_NAME} environment variable."
        )

    # 1. Try 64-char hex
    if len(raw) == 64:
        try:
            decoded = bytes.fromhex(raw)
            if len(decoded) == KEY_SIZE:
                return decoded
        except ValueError:
            pass

    # 2. Try base64 (standard or urlsafe) decoding to exactly 32 bytes
    for decoder in (base64.b64decode, base64.urlsafe_b64decode):
        try:
            padded = raw + "=" * (-len(raw) % 4)
            decoded = decoder(padded, validate=True) if decoder is base64.b64decode else decoder(padded)
            if len(decoded) == KEY_SIZE:
                return decoded
        except (binascii.Error, ValueError):
            pass

    # 3. Fallback: derive 256-bit key from strong passphrase
    if len(raw) < MIN_PASSPHRASE_LENGTH:
        raise EncryptionError(
            f"{ENV_KEY_NAME} must be a 32-byte hex/base64 key or at least "
            f"{MIN_PASSPHRASE_LENGTH} characters long."
        )
    return hashlib.sha256(b"kirim-doa-aes256-gcm-v1:" + raw.encode("utf-8")).digest()


def encrypt_bytes(plaintext: bytes, key: bytes, aad: bytes | None = None) -> bytes:
    """Encrypt bytes using AES-256-GCM with versioned format: version + nonce + ciphertext+tag."""
    if len(key) != KEY_SIZE:
        raise EncryptionError("Invalid encryption key length; expected 32 bytes.")
    nonce = secrets.token_bytes(NONCE_SIZE)
    aesgcm = AESGCM(key)
    ciphertext = aesgcm.encrypt(nonce, plaintext, aad)
    return FORMAT_VERSION + nonce + ciphertext


def decrypt_bytes(blob: bytes, key: bytes, aad: bytes | None = None) -> bytes:
    """Decrypt and authenticate a versioned AES-256-GCM payload."""
    if len(key) != KEY_SIZE:
        raise EncryptionError("Invalid encryption key length; expected 32 bytes.")
    min_len = len(FORMAT_VERSION) + NONCE_SIZE + 16  # 16-byte GCM tag
    if len(blob) < min_len:
        raise EncryptionError("Encrypted payload is truncated or corrupted.")

    version = blob[: len(FORMAT_VERSION)]
    if version != FORMAT_VERSION:
        raise EncryptionError("Unsupported encrypted payload version.")

    nonce_start = len(FORMAT_VERSION)
    nonce_end = nonce_start + NONCE_SIZE
    nonce = blob[nonce_start:nonce_end]
    ciphertext = blob[nonce_end:]

    aesgcm = AESGCM(key)
    try:
        return aesgcm.decrypt(nonce, ciphertext, aad)
    except InvalidTag as exc:
        raise EncryptionError(
            "Decryption failed: authentication tag mismatch or wrong key."
        ) from exc


def encrypt_text(plaintext: str, key: bytes, aad: bytes | None = None) -> str:
    """Encrypt UTF-8 text and return a URL-safe base64 token."""
    encrypted = encrypt_bytes(plaintext.encode("utf-8"), key, aad=aad)
    return base64.urlsafe_b64encode(encrypted).decode("ascii")


def decrypt_text(token: str, key: bytes, aad: bytes | None = None) -> str:
    """Decrypt a URL-safe base64 token back into UTF-8 text."""
    try:
        blob = base64.urlsafe_b64decode(token.encode("ascii"))
    except (binascii.Error, ValueError) as exc:
        raise EncryptionError("Invalid base64 ciphertext token.") from exc
    return decrypt_bytes(blob, key, aad=aad).decode("utf-8")


def encrypt_file(src_path: Path, dst_path: Path, key: bytes) -> None:
    """Encrypt a file atomically to dst_path."""
    plaintext = src_path.read_bytes()
    encrypted = encrypt_bytes(plaintext, key, aad=b"kirim-doa-sqlite-db-v1")
    tmp_dst = dst_path.with_suffix(dst_path.suffix + ".tmp")
    tmp_dst.write_bytes(encrypted)
    tmp_dst.replace(dst_path)


def decrypt_file(src_path: Path, dst_path: Path, key: bytes) -> None:
    """Decrypt an encrypted file to dst_path."""
    if not src_path.exists():
        raise EncryptionError(f"Encrypted file not found: {src_path}")
    blob = src_path.read_bytes()
    plaintext = decrypt_bytes(blob, key, aad=b"kirim-doa-sqlite-db-v1")
    dst_path.write_bytes(plaintext)


def generate_secret_key() -> str:
    """Generate a cryptographically random Secret Key formatted as KRD-XXXX-XXXX."""
    part1 = "".join(secrets.choice(_SECRET_KEY_ALPHABET) for _ in range(4))
    part2 = "".join(secrets.choice(_SECRET_KEY_ALPHABET) for _ in range(4))
    return f"KRD-{part1}-{part2}"


def normalize_secret_key(secret_key: str) -> str:
    """Normalize Secret Key spacing and casing before hashing or comparison."""
    return secret_key.strip().upper()


def hash_secret_key(secret_key: str) -> str:
    """Return the SHA-256 hex digest of a normalized Secret Key."""
    normalized = normalize_secret_key(secret_key)
    if not normalized:
        raise EncryptionError("Secret Key cannot be empty.")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def verify_secret_key(secret_key: str, expected_hash: str) -> bool:
    """Verify a Secret Key against its stored SHA-256 hash using constant-time comparison."""
    if not secret_key or not expected_hash:
        return False
    actual_hash = hash_secret_key(secret_key)
    return hmac.compare_digest(actual_hash, expected_hash.strip().lower())


def derive_payload_key(secret_key: str) -> bytes:
    """Derive a domain-separated 256-bit AES key from a Secret Key for browser/Python payload encryption."""
    normalized = normalize_secret_key(secret_key)
    if not normalized:
        raise EncryptionError("Secret Key cannot be empty.")
    return hashlib.sha256(b"kirim-doa-payload-v1:" + normalized.encode("utf-8")).digest()


def encrypt_doa_payload(
    sender_name: str,
    doa_content: str,
    secret_key: str,
    doa_id: str,
) -> str:
    """Encrypt sender_name and doa_content with the Secret Key so public queue JSON stays confidential."""
    payload_key = derive_payload_key(secret_key)
    payload_json = json.dumps(
        {"sender_name": sender_name, "doa_content": doa_content},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return encrypt_text(payload_json, payload_key, aad=doa_id.encode("utf-8"))


def decrypt_doa_payload(token: str, secret_key: str, doa_id: str) -> dict[str, str]:
    """Decrypt an encrypted doa payload token using the Secret Key."""
    payload_key = derive_payload_key(secret_key)
    decoded = decrypt_text(token, payload_key, aad=doa_id.encode("utf-8"))
    data = json.loads(decoded)
    return {
        "sender_name": str(data.get("sender_name", "")),
        "doa_content": str(data.get("doa_content", "")),
    }
