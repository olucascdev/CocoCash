package expenses

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/cococash/backend/internal/database"
)

// maxRemaining limita erros de digitação na contagem.
const maxRemaining = 1_000_000

// SetCount grava quantos cocos sobraram no fim do dia; repetir o dia substitui.
func (s Service) SetCount(ctx context.Context, userID string, c Count) error {
	if c.Remaining < 0 || c.Remaining > maxRemaining {
		return ErrInvalidQuantity
	}
	if err := s.validateDate(c.Date); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO coconut_counts(user_id, counted_on, remaining, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id, counted_on) DO UPDATE SET remaining = excluded.remaining, updated_at = excluded.updated_at`,
		userID, c.Date, c.Remaining, database.FormatTime(s.Now()))
	return err
}

// LastCount devolve a contagem mais recente, ou nil.
func (s Service) LastCount(ctx context.Context, userID string) (*Count, error) {
	return s.count(ctx, `SELECT counted_on, remaining FROM coconut_counts WHERE user_id = ? ORDER BY counted_on DESC LIMIT 1`, userID)
}

func (s Service) count(ctx context.Context, query string, args ...any) (*Count, error) {
	var c Count
	err := s.DB.QueryRowContext(ctx, query, args...).Scan(&c.Date, &c.Remaining)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

// Coconuts é a média de venda por coco de um período.
//
// Basis "count": cocos que saíram entre duas contagens (sobra anterior + comprados − sobra
// atual). Basis "purchase": sem contagem que sirva, usa os cocos comprados no período.
// From e To (inclusivos) são os dias de onde saíram os cocos e as vendas da média.
type Coconuts struct {
	Bought       int64  `json:"bought"` // no período pedido
	CostCents    int64  `json:"cost_cents"`
	Basis        string `json:"basis"`
	Used         int64  `json:"used"`
	Remaining    *int64 `json:"remaining"`
	SalesCents   int64  `json:"sales_cents"`
	AverageCents int64  `json:"average_cents"`
	From         string `json:"from"`
	To           string `json:"to"`
	// Mismatch: sobraram mais cocos do que havia; provavelmente faltou lançar uma compra.
	Mismatch bool `json:"mismatch"`
}

func addDay(date string, n int) string {
	t, _ := time.Parse(dateLayout, date) // datas vindas do banco, já validadas
	return t.AddDate(0, 0, n).Format(dateLayout)
}

func (s Service) purchases(ctx context.Context, userID, from, to string) (quantity, cost int64, err error) {
	err = s.DB.QueryRowContext(ctx, `SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(amount_cents), 0) FROM expenses
		WHERE user_id = ? AND category = ? AND canceled_at IS NULL AND spent_on >= ? AND spent_on < ?`,
		userID, Coconut, from, to).Scan(&quantity, &cost)
	return quantity, cost, err
}

// opening acha o ponto de partida da conta: a sobra inicial e o primeiro dia contado depois
// dela. Usa a última contagem antes do período; sem ela, o começo do controle (a primeira
// contagem ou, se veio antes, a primeira compra, partindo de zero). ok = false se não houver.
func (s Service) opening(ctx context.Context, userID, start string, closing Count) (remaining int64, from string, ok bool, err error) {
	prev, err := s.count(ctx, `SELECT counted_on, remaining FROM coconut_counts WHERE user_id = ? AND counted_on < ?
		ORDER BY counted_on DESC LIMIT 1`, userID, start)
	if err != nil {
		return 0, "", false, err
	}
	if prev != nil {
		return prev.Remaining, addDay(prev.Date, 1), true, nil
	}
	first, err := s.count(ctx, `SELECT counted_on, remaining FROM coconut_counts WHERE user_id = ? ORDER BY counted_on LIMIT 1`, userID)
	if err != nil || first == nil {
		return 0, "", false, err
	}
	var bought sql.NullString
	if err := s.DB.QueryRowContext(ctx, `SELECT MIN(spent_on) FROM expenses WHERE user_id = ? AND category = ? AND canceled_at IS NULL`,
		userID, Coconut).Scan(&bought); err != nil {
		return 0, "", false, err
	}
	if bought.Valid && bought.String <= first.Date {
		return 0, bought.String, true, nil
	}
	if first.Date < closing.Date {
		return first.Remaining, addDay(first.Date, 1), true, nil
	}
	return 0, "", false, nil
}

// Coconuts calcula a média por coco de [start, end). `sales` soma as vendas de [from, to).
// Devolve nil quando não há compra nem contagem no período.
func (s Service) Coconuts(ctx context.Context, userID, start, end string, sales func(from, to string) (int64, error)) (*Coconuts, error) {
	var c Coconuts
	var err error
	if c.Bought, c.CostCents, err = s.purchases(ctx, userID, start, end); err != nil {
		return nil, err
	}
	closing, err := s.count(ctx, `SELECT counted_on, remaining FROM coconut_counts WHERE user_id = ? AND counted_on >= ? AND counted_on < ?
		ORDER BY counted_on DESC LIMIT 1`, userID, start, end)
	if err != nil {
		return nil, err
	}
	if closing == nil && c.Bought == 0 {
		return nil, nil
	}
	c.Basis, c.Used, c.From, c.To = "purchase", c.Bought, start, addDay(end, -1)
	if closing != nil {
		c.Remaining = &closing.Remaining
		left, from, ok, err := s.opening(ctx, userID, start, *closing)
		if err != nil {
			return nil, err
		}
		if ok {
			bought, _, err := s.purchases(ctx, userID, from, addDay(closing.Date, 1))
			if err != nil {
				return nil, err
			}
			if used := left + bought - closing.Remaining; used >= 0 {
				c.Basis, c.Used, c.From, c.To = "count", used, from, closing.Date
			} else {
				c.Mismatch = true
			}
		}
	}
	if c.SalesCents, err = sales(c.From, addDay(c.To, 1)); err != nil {
		return nil, err
	}
	if c.Used > 0 {
		c.AverageCents = (c.SalesCents + c.Used/2) / c.Used
	}
	return &c, nil
}
