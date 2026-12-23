// Package expenses cuida das despesas do vendedor e da contagem de cocos. Toda consulta é
// filtrada pelo usuário: dado de outra conta é indistinguível de inexistente.
package expenses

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
	ErrNotFound        = errors.New("despesa não encontrada")
	ErrCanceled        = errors.New("despesa cancelada")
	ErrInvalidAmount   = errors.New("valor da despesa inválido")
	ErrInvalidDate     = errors.New("data da despesa inválida")
	ErrInvalidQuantity = errors.New("quantidade inválida")
	ErrInvalidInput    = errors.New("dados da despesa inválidos")
)

// Coconut é a única categoria com quantidade obrigatória: dela sai a média por coco.
const Coconut = "coco"

const (
	dateLayout   = "2006-01-02"
	maxQuantity  = 1_000_000
	maxNoteRunes = 120
	// A categoria é um dos ids fixos do app ou o nome que o vendedor digitou; não há cadastro.
	maxCategoryRunes = 40
)

// Expense é uma despesa já paga.
type Expense struct {
	ID          string  `json:"id"`
	OperationID string  `json:"operation_id"`
	Category    string  `json:"category"`
	AmountCents int64   `json:"amount_cents"`
	Quantity    *int64  `json:"quantity"`
	Note        *string `json:"note"`
	SpentOn     string  `json:"spent_on"`
	CanceledAt  *string `json:"canceled_at"`
	CreatedAt   string  `json:"created_at"`
}

// Input são os campos editáveis.
type Input struct {
	Category    string
	AmountCents int64
	Quantity    *int64
	Note        string
	SpentOn     string
}

// CategoryTotal soma uma categoria. Quantity é nil se nenhum lançamento informou quantidade.
type CategoryTotal struct {
	Category   string `json:"category"`
	TotalCents int64  `json:"total_cents"`
	Quantity   *int64 `json:"quantity"`
}

// Count é a sobra de cocos no fim de um dia.
type Count struct {
	Date      string `json:"date"`
	Remaining int64  `json:"remaining"`
}

// Service reúne as operações de despesas.
type Service struct {
	DB              *sql.DB
	Now             func() time.Time
	Loc             *time.Location
	MaxCents        int64
	FutureTolerance time.Duration
	MaxAge          time.Duration
}

func (s Service) validateDate(d string) error {
	t, err := time.Parse(dateLayout, d)
	if err != nil || t.Format(dateLayout) != d {
		return ErrInvalidDate
	}
	now := s.Now()
	if d > now.Add(s.FutureTolerance).In(s.Loc).Format(dateLayout) || d < now.Add(-s.MaxAge).In(s.Loc).Format(dateLayout) {
		return ErrInvalidDate
	}
	return nil
}

func (s Service) validate(in *Input) error {
	in.Category = strings.Join(strings.Fields(in.Category), " ")
	in.Note = strings.Join(strings.Fields(in.Note), " ")
	switch {
	case in.Category == "",
		!utf8.ValidString(in.Category), utf8.RuneCountInString(in.Category) > maxCategoryRunes,
		!utf8.ValidString(in.Note), utf8.RuneCountInString(in.Note) > maxNoteRunes:
		return ErrInvalidInput
	case in.AmountCents <= 0 || in.AmountCents > s.MaxCents:
		return ErrInvalidAmount
	case in.Quantity == nil && in.Category == Coconut,
		in.Quantity != nil && (*in.Quantity <= 0 || *in.Quantity > maxQuantity):
		return ErrInvalidQuantity
	}
	return nil
}

const columns = `id, operation_id, category, amount_cents, quantity, note, spent_on, canceled_at, created_at`

func scan(row interface{ Scan(...any) error }) (Expense, error) {
	var e Expense
	err := row.Scan(&e.ID, &e.OperationID, &e.Category, &e.AmountCents, &e.Quantity, &e.Note, &e.SpentOn, &e.CanceledAt, &e.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return e, ErrNotFound
	}
	return e, err
}

func noteArg(note string) any {
	if note == "" {
		return nil
	}
	return note
}

// Find devolve a despesa desta conta com esse operation_id.
func (s Service) Find(ctx context.Context, userID, operationID string) (Expense, error) {
	return scan(s.DB.QueryRowContext(ctx, `SELECT `+columns+` FROM expenses WHERE user_id = ? AND operation_id = ?`, userID, operationID))
}

func (s Service) get(ctx context.Context, userID, id string) (Expense, error) {
	return scan(s.DB.QueryRowContext(ctx, `SELECT `+columns+` FROM expenses WHERE user_id = ? AND id = ?`, userID, id))
}

// Create registra a despesa. Reenvio do mesmo operation_id devolve a existente, no estado
// atual e sem revalidar (um envio tardio não vira erro), com created = false.
func (s Service) Create(ctx context.Context, userID, operationID string, in Input) (e Expense, created bool, err error) {
	if e, err = s.Find(ctx, userID, operationID); !errors.Is(err, ErrNotFound) {
		return e, false, err
	}
	if err = s.validate(&in); err != nil {
		return e, false, err
	}
	if err = s.validateDate(in.SpentOn); err != nil {
		return e, false, err
	}
	now := database.FormatTime(s.Now())
	res, err := s.DB.ExecContext(ctx, `INSERT INTO expenses(id, user_id, operation_id, category, amount_cents, quantity, note, spent_on, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, operation_id) DO NOTHING`,
		uuid.NewString(), userID, operationID, in.Category, in.AmountCents, in.Quantity, noteArg(in.Note), in.SpentOn, now, now)
	if err != nil {
		return e, false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return e, false, err
	}
	e, err = s.Find(ctx, userID, operationID)
	return e, n == 1, err
}

// Update substitui os campos editáveis de uma despesa não cancelada.
func (s Service) Update(ctx context.Context, userID, id string, in Input) (Expense, error) {
	cur, err := s.get(ctx, userID, id)
	if err != nil {
		return cur, err
	}
	if err := s.validate(&in); err != nil {
		return cur, err
	}
	// A data original continua válida mesmo depois do prazo.
	if in.SpentOn != cur.SpentOn {
		if err := s.validateDate(in.SpentOn); err != nil {
			return cur, err
		}
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE expenses SET category = ?, amount_cents = ?, quantity = ?, note = ?, spent_on = ?, updated_at = ?
		WHERE user_id = ? AND id = ? AND canceled_at IS NULL`,
		in.Category, in.AmountCents, in.Quantity, noteArg(in.Note), in.SpentOn, database.FormatTime(s.Now()), userID, id)
	if err != nil {
		return cur, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return cur, err
	} else if n == 0 {
		return cur, ErrCanceled
	}
	return s.get(ctx, userID, id)
}

// Cancel tira a despesa das somas sem apagar o registro. Idempotente.
func (s Service) Cancel(ctx context.Context, userID, id string) (Expense, error) {
	now := database.FormatTime(s.Now())
	if _, err := s.DB.ExecContext(ctx, `UPDATE expenses SET canceled_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND canceled_at IS NULL`,
		now, now, userID, id); err != nil {
		return Expense{}, err
	}
	return s.get(ctx, userID, id)
}

// List devolve as despesas de [from, to), canceladas incluídas, mais novas primeiro.
func (s Service) List(ctx context.Context, userID, from, to string) ([]Expense, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+columns+` FROM expenses WHERE user_id = ? AND spent_on >= ? AND spent_on < ?
		ORDER BY spent_on DESC, created_at DESC, id`, userID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Expense{}
	for rows.Next() {
		e, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// Totals soma as despesas válidas de [from, to), por categoria (maior valor primeiro).
func (s Service) Totals(ctx context.Context, userID, from, to string) (total int64, by []CategoryTotal, err error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT category, SUM(amount_cents), SUM(quantity) FROM expenses
		WHERE user_id = ? AND canceled_at IS NULL AND spent_on >= ? AND spent_on < ?
		GROUP BY category ORDER BY 2 DESC, 1`, userID, from, to)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()
	by = []CategoryTotal{}
	for rows.Next() {
		var c CategoryTotal
		if err := rows.Scan(&c.Category, &c.TotalCents, &c.Quantity); err != nil {
			return 0, nil, err
		}
		total += c.TotalCents
		by = append(by, c)
	}
	return total, by, rows.Err()
}
