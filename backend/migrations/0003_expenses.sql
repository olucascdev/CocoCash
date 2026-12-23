-- CocoCash — despesas do dia a dia e contagem de cocos. SOMENTE ADITIVA.
-- Datas: YYYY-MM-DD no fuso do negócio. A despesa conta inteira no dia em que foi paga.

CREATE TABLE expenses (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id),
    operation_id TEXT NOT NULL, -- UUID gerado no aparelho: reenvio não duplica
    category     TEXT NOT NULL CHECK (length(category) > 0),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    quantity     INTEGER CHECK (quantity > 0),
    note         TEXT,
    spent_on     TEXT NOT NULL,
    canceled_at  TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    UNIQUE (user_id, operation_id)
) STRICT;

CREATE INDEX idx_expenses_user_date ON expenses(user_id, spent_on);

-- Quantos cocos sobraram no fim do dia. Contar de novo no mesmo dia substitui.
CREATE TABLE coconut_counts (
    user_id    TEXT NOT NULL REFERENCES users(id),
    counted_on TEXT NOT NULL,
    remaining  INTEGER NOT NULL CHECK (remaining >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, counted_on)
) STRICT;
