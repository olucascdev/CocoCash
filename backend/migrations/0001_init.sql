-- CocoCash — esquema inicial (spec §7)
-- Timestamps: texto UTC no formato 2006-01-02T15:04:05.000Z (comparável lexicograficamente).

CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email)) AND length(email) > 0),
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
    created_at    TEXT NOT NULL
) STRICT;

CREATE TABLE refresh_sessions (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TEXT NOT NULL,
    revoked_at  TEXT,
    replaced_by TEXT,
    created_at  TEXT NOT NULL
) STRICT;

CREATE INDEX idx_refresh_sessions_user ON refresh_sessions(user_id);

CREATE TABLE sales (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users(id),
    amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
    source         TEXT NOT NULL CHECK (length(source) > 0),
    external_id    TEXT,
    payment_method TEXT,
    transcription  TEXT,
    status         TEXT NOT NULL CHECK (status IN ('completed', 'canceled')),
    sold_at        TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    canceled_at    TEXT,
    CHECK ((status = 'canceled') = (canceled_at IS NOT NULL)),
    UNIQUE (user_id, source, external_id)
) STRICT;

CREATE INDEX idx_sales_user_sold_at ON sales(user_id, sold_at);
CREATE INDEX idx_sales_user_status_sold_at ON sales(user_id, status, sold_at);

CREATE TABLE voice_operations (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id),
    sold_at       TEXT NOT NULL,
    status        TEXT NOT NULL CHECK (status IN ('accepted', 'needs_review', 'discarded')),
    sale_id       TEXT UNIQUE REFERENCES sales(id),
    transcription TEXT,
    reason        TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    CHECK ((status = 'accepted') = (sale_id IS NOT NULL))
) STRICT;

CREATE INDEX idx_voice_operations_user_status ON voice_operations(user_id, status, sold_at);
