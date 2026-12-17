package billing

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
)

var (
	ErrNotFound       = errors.New("cliente ou pagamento não encontrado")
	ErrInvalidPayment = errors.New("pagamento inválido")
	ErrInvalidDate    = errors.New("data inválida")
	ErrConflict       = errors.New("identificador de pagamento já usado")
)

const (
	maxMonths      = 60
	maxAmountCents = 100_000_000
	maxNoteRunes   = 500
)

// Payment é um pagamento de mensalidade registrado pelo administrador.
type Payment struct {
	ID          string  `json:"id"`
	AmountCents int64   `json:"amount_cents"`
	Months      int     `json:"months"`
	PaidAt      string  `json:"paid_at"`
	CoversUntil string  `json:"covers_until"`
	CanceledAt  *string `json:"canceled_at"`
	Note        *string `json:"note"`
	CreatedAt   string  `json:"created_at"`
}

// NewPayment é a entrada de um pagamento. ID vem da tela (reenvio não duplica).
type NewPayment struct {
	ID          string `json:"id"`
	Months      int    `json:"months"`
	AmountCents int64  `json:"amount_cents"`
	PaidAt      string `json:"paid_at"` // "" = hoje
	Note        string `json:"note"`
}

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

const paymentColumns = `id, amount_cents, months, paid_at, covers_until, canceled_at, note, created_at`

func scanPayment(row interface{ Scan(...any) error }) (Payment, error) {
	var p Payment
	err := row.Scan(&p.ID, &p.AmountCents, &p.Months, &p.PaidAt, &p.CoversUntil, &p.CanceledAt, &p.Note, &p.CreatedAt)
	return p, err
}

// Payments lista os pagamentos do cliente, mais novo primeiro, cancelados incluídos.
func Payments(ctx context.Context, q querier, userID string) ([]Payment, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+paymentColumns+` FROM payments WHERE user_id = ? ORDER BY seq DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Payment{}
	for rows.Next() {
		p, err := scanPayment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

type account struct {
	due, base string
	baseSeq   int64
}

// loadAccount só alcança clientes: administrador é "não encontrado".
func loadAccount(ctx context.Context, q querier, userID string) (account, error) {
	var a account
	err := q.QueryRowContext(ctx, `SELECT COALESCE(due_date, ''), COALESCE(due_base_date, ''), due_base_seq
		FROM users WHERE id = ? AND role = 'client'`, userID).Scan(&a.due, &a.base, &a.baseSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return a, ErrNotFound
	}
	if a.base == "" {
		a.base = a.due
	}
	return a, err
}

type step struct {
	id, covers string
}

// replay percorre, na ordem de registro, os pagamentos válidos posteriores à base.
func replay(ctx context.Context, q querier, userID string, a account) (schedule, []step, error) {
	rows, err := q.QueryContext(ctx, `SELECT id, paid_at, months FROM payments
		WHERE user_id = ? AND canceled_at IS NULL AND seq > ? ORDER BY seq`, userID, a.baseSeq)
	if err != nil {
		return schedule{}, nil, err
	}
	defer rows.Close()
	s := newSchedule(a.base)
	var steps []step
	for rows.Next() {
		var id, paidAt string
		var months int
		if err := rows.Scan(&id, &paidAt, &months); err != nil {
			return s, nil, err
		}
		if s, err = s.pay(paidAt, months); err != nil {
			return s, nil, err
		}
		steps = append(steps, step{id, s.due})
	}
	return s, steps, rows.Err()
}

// recalculate refaz due_date e o covers_until dos pagamentos válidos.
func recalculate(ctx context.Context, tx *sql.Tx, userID string) error {
	a, err := loadAccount(ctx, tx, userID)
	if err != nil {
		return err
	}
	s, steps, err := replay(ctx, tx, userID, a)
	if err != nil {
		return err
	}
	for _, st := range steps {
		if _, err := tx.ExecContext(ctx, `UPDATE payments SET covers_until = ? WHERE id = ?`, st.covers, st.id); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE users SET due_date = NULLIF(?, '') WHERE id = ?`, s.due, userID)
	return err
}

// SetDueDate grava um vencimento definido à mão como nova base ("" remove o vencimento).
// Os pagamentos já registrados deixam de participar do cálculo.
func SetDueDate(ctx context.Context, tx *sql.Tx, userID, date string) error {
	if date != "" && !ValidDate(date) {
		return ErrInvalidDate
	}
	_, err := tx.ExecContext(ctx, `UPDATE users SET due_date = NULLIF(?1, ''), due_base_date = NULLIF(?1, ''),
		due_base_seq = (SELECT COALESCE(MAX(seq), 0) FROM payments) WHERE id = ?2`, date, userID)
	return err
}

// paidDate aplica o padrão (hoje) e recusa datas futuras.
func paidDate(paidAt, today string) (string, error) {
	if paidAt == "" {
		return today, nil
	}
	if !ValidDate(paidAt) || paidAt > today {
		return "", ErrInvalidDate
	}
	return paidAt, nil
}

func validMonths(m int) bool { return m >= 1 && m <= maxMonths }

// AddPayment registra um pagamento e recalcula o vencimento dentro da transação.
// Reenvio do mesmo ID devolve o registro existente com created = false.
func AddPayment(ctx context.Context, tx *sql.Tx, userID string, in NewPayment, today string, now time.Time) (p Payment, created bool, err error) {
	id, err := uuid.Parse(in.ID)
	note := strings.TrimSpace(in.Note)
	if err != nil || !validMonths(in.Months) || in.AmountCents < 0 || in.AmountCents > maxAmountCents ||
		utf8.RuneCountInString(note) > maxNoteRunes {
		return p, false, ErrInvalidPayment
	}
	a, err := loadAccount(ctx, tx, userID)
	if err != nil {
		return p, false, err
	}
	var owner string
	err = tx.QueryRowContext(ctx, `SELECT user_id FROM payments WHERE id = ?`, id.String()).Scan(&owner)
	switch {
	case err == nil && owner != userID:
		return p, false, ErrConflict
	case err == nil:
		p, err = scanPayment(tx.QueryRowContext(ctx, `SELECT `+paymentColumns+` FROM payments WHERE id = ?`, id.String()))
		return p, false, err
	case !errors.Is(err, sql.ErrNoRows):
		return p, false, err
	}
	paidAt, err := paidDate(in.PaidAt, today)
	if err != nil {
		return p, false, err
	}
	// Sem vencimento anterior, a base é a data do primeiro pagamento: cancelá-lo não deixa
	// a conta sem vencimento (e portanto sem bloqueio).
	base := a.base
	if base == "" {
		base = paidAt
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET due_base_date = ? WHERE id = ?`, base, userID); err != nil {
		return p, false, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO payments(id, user_id, amount_cents, months, paid_at, covers_until, note, created_at)
		VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?)`,
		id.String(), userID, in.AmountCents, in.Months, paidAt, paidAt, note, database.FormatTime(now)); err != nil {
		return p, false, err
	}
	if err := recalculate(ctx, tx, userID); err != nil {
		return p, false, err
	}
	p, err = scanPayment(tx.QueryRowContext(ctx, `SELECT `+paymentColumns+` FROM payments WHERE id = ?`, id.String()))
	return p, true, err
}

// CancelPayment cancela um pagamento e refaz o percurso. Idempotente.
func CancelPayment(ctx context.Context, tx *sql.Tx, paymentID string, now time.Time) (p Payment, userID string, err error) {
	err = tx.QueryRowContext(ctx, `SELECT p.user_id FROM payments p JOIN users u ON u.id = p.user_id
		WHERE p.id = ? AND u.role = 'client'`, paymentID).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return p, "", ErrNotFound
	}
	if err != nil {
		return p, "", err
	}
	res, err := tx.ExecContext(ctx, `UPDATE payments SET canceled_at = ? WHERE id = ? AND canceled_at IS NULL`,
		database.FormatTime(now), paymentID)
	if err != nil {
		return p, "", err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		if err := recalculate(ctx, tx, userID); err != nil {
			return p, "", err
		}
	}
	p, err = scanPayment(tx.QueryRowContext(ctx, `SELECT `+paymentColumns+` FROM payments WHERE id = ?`, paymentID))
	return p, userID, err
}

// Preview calcula o vencimento que um pagamento produziria, sem gravar. userID "" é um
// cadastro novo; dueDate, se informado, é o vencimento inicial dele.
func Preview(ctx context.Context, q querier, userID, dueDate string, months int, paidAt, today string) (string, error) {
	if !validMonths(months) {
		return "", ErrInvalidPayment
	}
	paidAt, err := paidDate(paidAt, today)
	if err != nil {
		return "", err
	}
	if dueDate != "" && !ValidDate(dueDate) {
		return "", ErrInvalidDate
	}
	s := newSchedule(dueDate)
	if userID != "" {
		a, err := loadAccount(ctx, q, userID)
		if err != nil {
			return "", err
		}
		if s, _, err = replay(ctx, q, userID, a); err != nil {
			return "", err
		}
	}
	s, err = s.pay(paidAt, months)
	return s.due, err
}
