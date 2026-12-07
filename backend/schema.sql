PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS doa (
    id TEXT PRIMARY KEY,
    sender_name TEXT NOT NULL,
    sender_phone_encrypted TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Umum',
    prayer_location TEXT NOT NULL DEFAULT 'Makkah' CHECK (prayer_location IN ('Makkah', 'Madinah')),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    doa_content TEXT NOT NULL,
    key_hash TEXT NOT NULL,
    payload_encrypted TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'authorized', 'completed')),
    created_at TEXT NOT NULL,
    authorized_at TEXT,
    read_at TEXT,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doa_status_created ON doa (status, created_at);
CREATE INDEX IF NOT EXISTS idx_doa_status_location_created ON doa (status, prayer_location, created_at);
CREATE INDEX IF NOT EXISTS idx_doa_expires_at ON doa (expires_at);

CREATE TABLE IF NOT EXISTS doa_stats (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    total_submitted INTEGER NOT NULL DEFAULT 0,
    total_completed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doa_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'ms',
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS amalan (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    arabic TEXT NOT NULL,
    transliteration TEXT NOT NULL,
    translation TEXT NOT NULL,
    category TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
);
