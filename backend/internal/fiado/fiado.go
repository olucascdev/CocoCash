// Package fiado cuida dos devedores, saldos e recebimentos de vendas fiadas. Toda consulta
// é filtrada pelo usuário: dado de outra conta é indistinguível de inexistente.
package fiado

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
	ErrNotFound      = errors.New("devedor ou recebimento não encontrado")
	ErrInvalidName   = errors.New("nome do devedor inválido")
	ErrInvalidAmount = errors.New("valor do recebimento inválido")
	ErrExceedsDebt   = errors.New("valor acima da dívida")
)

const maxNameRunes = 60

// Debtor é quem comprou fiado.
type Debtor struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	BalanceCents int64   `json:"balance_cents"`
	LastSaleAt   *string `json:"last_sale_at"`
}

// Receipt é um pagamento (total ou parcial) de dívida. Não é venda.
type Receipt struct {
	ID          string  `json:"id"`
	OperationID string  `json:"operation_id"`
	DebtorID    string  `json:"debtor_id"`
	AmountCents int64   `json:"amount_cents"`
	ReceivedAt  string  `json:"received_at"`
	CanceledAt  *string `json:"canceled_at"`
}

// Entry é uma linha do extrato do devedor.
type Entry struct {
	Type        string `json:"type"` // sale | receipt
	ID          string `json:"id"`
	AmountCents int64  `json:"amount_cents"`
	At          string `json:"at"`
	Status      string `json:"status"` // completed | canceled
}

type querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// normalizeName colapsa espaços; a chave ignora também maiúsculas.
func normalizeName(name string) (display, key string, err error) {
	display = strings.Join(strings.Fields(name), " ")
	if display == "" || !utf8.ValidString(display) || utf8.RuneCountInString(display) > maxNameRunes {
		return "", "", ErrInvalidName
	}
	return display, strings.ToLower(display), nil
}

// EnsureDebtor acha ou cria o devedor pelo nome, na transação do chamador.
func EnsureDebtor(ctx context.Context, q querier, userID, name string, now time.Time) (id, display string, err error) {
	id, display, _, err = ensureDebtor(ctx, q, userID, name, now)
	return id, display, err
}

// ensureDebtor também informa se foi esta chamada que criou o cadastro.
func ensureDebtor(ctx context.Context, q querier, userID, name string, now time.Time) (id, display string, created bool, err error) {
	display, key, err := normalizeName(name)
	if err != nil {
		return "", "", false, err
	}
	res, err := q.ExecContext(ctx, `INSERT INTO debtors(id, user_id, name, name_key, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(user_id, name_key) DO NOTHING`, uuid.NewString(), userID, display, key, database.FormatTime(now))
	if err != nil {
		return "", "", false, err
	}
	inserted, err := res.RowsAffected()
	if err != nil {
		return "", "", false, err
	}
	err = q.QueryRowContext(ctx, `SELECT id, name FROM debtors WHERE user_id = ? AND name_key = ?`, userID, key).Scan(&id, &display)
	return id, display, inserted == 1, err
}

// Service reúne as operações de fiado.
type Service struct {
	DB  *sql.DB
	Now func() time.Time
}

// balances devolve os devedores com o saldo real (pode ser negativo se uma venda foi
// editada ou cancelada depois de recebida).
func balances(ctx context.Context, q querier, userID, debtorID string) ([]Debtor, error) {
	rows, err := q.QueryContext(ctx, `SELECT d.id, d.name,
		COALESCE((SELECT SUM(s.amount_cents) FROM sales s WHERE s.user_id = d.user_id AND s.debtor_id = d.id AND s.status = 'completed'), 0)
		- COALESCE((SELECT SUM(r.amount_cents) FROM debt_receipts r WHERE r.user_id = d.user_id AND r.debtor_id = d.id AND r.canceled_at IS NULL), 0) AS balance,
		(SELECT MAX(s.sold_at) FROM sales s WHERE s.user_id = d.user_id AND s.debtor_id = d.id AND s.status = 'completed')
		FROM debtors d WHERE d.user_id = ?1 AND (?2 = '' OR d.id = ?2)
		ORDER BY MAX(balance, 0) DESC, d.name_key`, userID, debtorID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Debtor{}
	for rows.Next() {
		var d Debtor
		if err := rows.Scan(&d.ID, &d.Name, &d.BalanceCents, &d.LastSaleAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// debtor devolve um devedor com o saldo como é exibido (nunca negativo).
func debtor(ctx context.Context, q querier, userID, id string) (Debtor, error) {
	if id == "" {
		return Debtor{}, ErrNotFound
	}
	list, err := balances(ctx, q, userID, id)
	if err != nil {
		return Debtor{}, err
	}
	if len(list) == 0 {
		return Debtor{}, ErrNotFound
	}
	d := list[0]
	d.BalanceCents = max(d.BalanceCents, 0)
	return d, nil
}

// List devolve o total a receber e os devedores, maior saldo primeiro (saldo zero incluído).
func (s Service) List(ctx context.Context, userID string) (total int64, list []Debtor, err error) {
	list, err = balances(ctx, s.DB, userID, "")
	for i := range list {
		list[i].BalanceCents = max(list[i].BalanceCents, 0)
		total += list[i].BalanceCents
	}
	return total, list, err
}

// Receivable é o total atual a receber.
func (s Service) Receivable(ctx context.Context, userID string) (int64, error) {
	total, _, err := s.List(ctx, userID)
	return total, err
}

// Create cadastra um devedor sem venda. Nome já existente devolve o cadastro atual, sem
// alterá-lo, com created = false.
func (s Service) Create(ctx context.Context, userID, name string) (d Debtor, created bool, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return d, false, err
	}
	defer tx.Rollback()
	id, _, created, err := ensureDebtor(ctx, tx, userID, name, s.Now())
	if err != nil {
		return d, false, err
	}
	if d, err = debtor(ctx, tx, userID, id); err != nil {
		return d, false, err
	}
	return d, created, tx.Commit()
}

// Statement devolve o devedor e seu extrato, mais novo primeiro.
func (s Service) Statement(ctx context.Context, userID, debtorID string) (Debtor, []Entry, error) {
	d, err := debtor(ctx, s.DB, userID, debtorID)
	if err != nil {
		return d, nil, err
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT 'sale', id, amount_cents, sold_at, status FROM sales WHERE user_id = ?1 AND debtor_id = ?2
		UNION ALL
		SELECT 'receipt', id, amount_cents, received_at, CASE WHEN canceled_at IS NULL THEN 'completed' ELSE 'canceled' END
		FROM debt_receipts WHERE user_id = ?1 AND debtor_id = ?2
		ORDER BY 4 DESC, 2 DESC`, userID, debtorID)
	if err != nil {
		return d, nil, err
	}
	defer rows.Close()
	entries := []Entry{}
	for rows.Next() {
		var e Entry
		if err := rows.Scan(&e.Type, &e.ID, &e.AmountCents, &e.At, &e.Status); err != nil {
			return d, nil, err
		}
		entries = append(entries, e)
	}
	return d, entries, rows.Err()
}

const receiptColumns = `id, operation_id, debtor_id, amount_cents, received_at, canceled_at`

func scanReceipt(row *sql.Row) (Receipt, error) {
	var r Receipt
	err := row.Scan(&r.ID, &r.OperationID, &r.DebtorID, &r.AmountCents, &r.ReceivedAt, &r.CanceledAt)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	return r, err
}

func findByOperation(ctx context.Context, q querier, userID, operationID string) (Receipt, error) {
	return scanReceipt(q.QueryRowContext(ctx,
		`SELECT `+receiptColumns+` FROM debt_receipts WHERE user_id = ? AND operation_id = ?`, userID, operationID))
}

// Find devolve o recebimento desta conta com esse operation_id.
func (s Service) Find(ctx context.Context, userID, operationID string) (Receipt, error) {
	return findByOperation(ctx, s.DB, userID, operationID)
}

// Debtor devolve um devedor da conta.
func (s Service) Debtor(ctx context.Context, userID, id string) (Debtor, error) {
	return debtor(ctx, s.DB, userID, id)
}

// NewReceipt é a entrada de um recebimento já validado quanto a operation_id e data.
type NewReceipt struct {
	UserID      string
	OperationID string
	DebtorName  string
	AmountCents int64
	ReceivedAt  time.Time
}

// Receive registra um recebimento. A transação (BEGIN IMMEDIATE) serializa envios
// simultâneos, então o saldo conferido é o saldo no momento da gravação. Reenvio do
// mesmo operation_id devolve o existente com created = false.
func (s Service) Receive(ctx context.Context, in NewReceipt) (r Receipt, d Debtor, created bool, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return r, d, false, err
	}
	defer tx.Rollback()
	r, err = findByOperation(ctx, tx, in.UserID, in.OperationID)
	if err == nil {
		d, err = debtor(ctx, tx, in.UserID, r.DebtorID)
		return r, d, false, err
	}
	if !errors.Is(err, ErrNotFound) {
		return r, d, false, err
	}
	_, key, err := normalizeName(in.DebtorName)
	if err != nil {
		return r, d, false, err
	}
	if in.AmountCents <= 0 {
		return r, d, false, ErrInvalidAmount
	}
	var debtorID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM debtors WHERE user_id = ? AND name_key = ?`, in.UserID, key).Scan(&debtorID)
	if errors.Is(err, sql.ErrNoRows) {
		return r, d, false, ErrNotFound
	}
	if err != nil {
		return r, d, false, err
	}
	if d, err = debtor(ctx, tx, in.UserID, debtorID); err != nil {
		return r, d, false, err
	}
	if in.AmountCents > d.BalanceCents {
		return r, d, false, ErrExceedsDebt
	}
	id := uuid.NewString()
	if _, err := tx.ExecContext(ctx, `INSERT INTO debt_receipts(id, user_id, debtor_id, operation_id, amount_cents, received_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, id, in.UserID, debtorID, in.OperationID, in.AmountCents,
		database.FormatTime(in.ReceivedAt), database.FormatTime(s.Now())); err != nil {
		return r, d, false, err
	}
	if r, err = findByOperation(ctx, tx, in.UserID, in.OperationID); err != nil {
		return r, d, false, err
	}
	if d, err = debtor(ctx, tx, in.UserID, debtorID); err != nil {
		return r, d, false, err
	}
	return r, d, true, tx.Commit()
}

// Cancel cancela um recebimento. Idempotente.
func (s Service) Cancel(ctx context.Context, userID, id string) (Receipt, Debtor, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Receipt{}, Debtor{}, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE debt_receipts SET canceled_at = ? WHERE id = ? AND user_id = ? AND canceled_at IS NULL`,
		database.FormatTime(s.Now()), id, userID); err != nil {
		return Receipt{}, Debtor{}, err
	}
	r, err := scanReceipt(tx.QueryRowContext(ctx, `SELECT `+receiptColumns+` FROM debt_receipts WHERE id = ? AND user_id = ?`, id, userID))
	if err != nil {
		return r, Debtor{}, err
	}
	d, err := debtor(ctx, tx, userID, r.DebtorID)
	if err != nil {
		return r, d, err
	}
	return r, d, tx.Commit()
}
