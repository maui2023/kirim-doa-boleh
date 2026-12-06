-- Cloudflare D1 schema for Kirim Doa
CREATE TABLE IF NOT EXISTS doa (
    id TEXT PRIMARY KEY,
    sender_name TEXT NOT NULL,
    sender_phone_encrypted TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Umum',
    doa_content TEXT NOT NULL,
    key_hash TEXT NOT NULL,
    payload_encrypted TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'authorized', 'completed')),
    created_at TEXT NOT NULL,
    authorized_at TEXT,
    read_at TEXT,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doa_status_created ON doa (status, created_at);
CREATE INDEX IF NOT EXISTS idx_doa_expires_at ON doa (expires_at);
