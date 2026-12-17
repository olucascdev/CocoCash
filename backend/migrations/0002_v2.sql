-- CocoCash v2 — multiusuário, cobrança e fiado. SOMENTE ADITIVA (docs/plano-v2.md §2).
-- Datas de cobrança: YYYY-MM-DD no fuso do negócio. Demais timestamps como na 0001.

-- billing_exempt = 1 por padrão: contas que já existem nunca são bloqueadas por vencimento.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('admin', 'client'));
ALTER TABLE users ADD COLUMN phone TEXT;
ALTER TABLE users ADD COLUMN city TEXT;
ALTER TABLE users ADD COLUMN monthly_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_fee_cents >= 0);
ALTER TABLE users ADD COLUMN due_date TEXT;
ALTER TABLE users ADD COLUMN billing_exempt INTEGER NOT NULL DEFAULT 1 CHECK (billing_exempt IN (0, 1));
ALTER TABLE users ADD COLUMN blocked_at TEXT;
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
-- Base do recálculo de due_date: vencimento definido à mão e o último payments.seq já existente
-- naquele momento. due_date = base + pagamentos não cancelados com seq > due_base_seq.
ALTER TABLE users ADD COLUMN due_base_date TEXT;
ALTER TABLE users ADD COLUMN due_base_seq INTEGER NOT NULL DEFAULT 0;
-- Incrementada ao trocar a senha: invalida na hora os access tokens já emitidos.
ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;

CREATE TABLE payments (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    id           TEXT NOT NULL UNIQUE, -- UUID gerado na tela: reenvio não duplica
    user_id      TEXT NOT NULL REFERENCES users(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    months       INTEGER NOT NULL CHECK (months BETWEEN 1 AND 60),
    paid_at      TEXT NOT NULL,
    covers_until TEXT NOT NULL,
    canceled_at  TEXT,
    note         TEXT,
    created_at   TEXT NOT NULL
) STRICT;

CREATE INDEX idx_payments_user ON payments(user_id, seq);
CREATE INDEX idx_payments_paid_at ON payments(paid_at);

CREATE TABLE debtors (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id),
    name       TEXT NOT NULL CHECK (length(name) > 0),
    name_key   TEXT NOT NULL CHECK (length(name_key) > 0), -- minúsculas, espaços colapsados
    created_at TEXT NOT NULL,
    UNIQUE (user_id, name_key)
) STRICT;

CREATE TABLE debt_receipts (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id),
    debtor_id    TEXT NOT NULL REFERENCES debtors(id),
    operation_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    received_at  TEXT NOT NULL,
    canceled_at  TEXT,
    created_at   TEXT NOT NULL,
    UNIQUE (user_id, operation_id)
) STRICT;

CREATE INDEX idx_debt_receipts_debtor ON debt_receipts(user_id, debtor_id);

-- NULL = venda recebida na hora (todas as anteriores à v2).
ALTER TABLE sales ADD COLUMN debtor_id TEXT REFERENCES debtors(id);
CREATE INDEX idx_sales_debtor ON sales(user_id, debtor_id) WHERE debtor_id IS NOT NULL;
