// Package sales centraliza validação, persistência e regras financeiras das vendas,
// independentemente da origem (voz hoje; integrações futuras via Source/ExternalID).
package sales

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/fiado"
)

const (
	StatusCompleted = "completed"
	StatusCanceled  = "canceled"

	SourceVoice  = "voice"
	SourceManual = "manual" // D-18: valor digitado pelo vendedor

	DefaultPageSize = 50
	MaxPageSize     = 200
)

var (
	ErrNotFound      = errors.New("venda não encontrada")
	ErrCanceled      = errors.New("venda cancelada")
	ErrInvalidAmount = errors.New("valor inválido")
	ErrInvalidInput  = errors.New("dados de venda inválidos")
	ErrInvalidCursor = errors.New("cursor inválido")
	ErrDuplicate     = errors.New("venda externa já registrada")
)

// Sale é a venda persistida.
type Sale struct {
	ID            string
	UserID        string
	AmountCents   int64
	Source        string
	ExternalID    *string
	PaymentMethod *string
	Transcription *string
	Status        string
	SoldAt        time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
	CanceledAt    *time.Time
	Debtor        *DebtorRef // nil = recebida na hora
}

// DebtorRef identifica quem comprou fiado.
type DebtorRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// RegisterSaleInput é independente da origem (spec §12).
type RegisterSaleInput struct {
	UserID        string
	AmountCents   int64
	Source        string
	ExternalID    *string
	PaymentMethod *string
	SoldAt        time.Time
	Transcription *string
	DebtorName    *string // fiado: o devedor é achado ou criado pelo nome
}

// Querier é satisfeito por *sql.DB e *sql.Tx, permitindo registrar uma venda dentro
// da transação de outro serviço (ex.: operação de voz + venda atômicas).
type Querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// Service implementa as regras de venda.
type Service struct {
	DB       *sql.DB
	MaxCents int64
	Now      func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// ValidateAmount aplica o domínio 1..MaxCents.
func (s *Service) ValidateAmount(cents int64) error {
	if cents <= 0 || cents > s.MaxCents {
		return ErrInvalidAmount
	}
	return nil
}

const saleCols = `id, user_id, amount_cents, source, external_id, payment_method, transcription, status, sold_at, created_at, updated_at, canceled_at`

// saleSelect acrescenta o devedor às colunas lidas.
const saleSelect = saleCols + `, debtor_id, (SELECT name FROM debtors WHERE debtors.id = sales.debtor_id)`

type scanner interface{ Scan(dest ...any) error }

func scanSale(r scanner) (Sale, error) {
	var s Sale
	var ext, pm, tr, canceled, debtorID, debtorName sql.NullString
	var sold, created, updated string
	if err := r.Scan(&s.ID, &s.UserID, &s.AmountCents, &s.Source, &ext, &pm, &tr, &s.Status, &sold, &created, &updated, &canceled, &debtorID, &debtorName); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Sale{}, ErrNotFound
		}
		return Sale{}, err
	}
	str := func(n sql.NullString) *string {
		if !n.Valid {
			return nil
		}
		v := n.String
		return &v
	}
	s.ExternalID, s.PaymentMethod, s.Transcription = str(ext), str(pm), str(tr)
	s.SoldAt, _ = database.ParseTime(sold)
	s.CreatedAt, _ = database.ParseTime(created)
	s.UpdatedAt, _ = database.ParseTime(updated)
	if canceled.Valid {
		t, _ := database.ParseTime(canceled.String)
		s.CanceledAt = &t
	}
	if debtorID.Valid {
		s.Debtor = &DebtorRef{ID: debtorID.String, Name: debtorName.String}
	}
	return s, nil
}

// Register cria uma venda `completed`.
func (s *Service) Register(ctx context.Context, in RegisterSaleInput) (Sale, error) {
	if in.DebtorName == nil {
		return s.RegisterTx(ctx, s.DB, in)
	}
	// Devedor e venda na mesma transação: falha na venda não deixa devedor órfão.
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Sale{}, err
	}
	defer tx.Rollback()
	sale, err := s.RegisterTx(ctx, tx, in)
	if err != nil {
		return Sale{}, err
	}
	return sale, tx.Commit()
}

// RegisterTx cria a venda usando q (tipicamente uma *sql.Tx do chamador; obrigatória
// quando há DebtorName).
func (s *Service) RegisterTx(ctx context.Context, q Querier, in RegisterSaleInput) (Sale, error) {
	if err := s.ValidateAmount(in.AmountCents); err != nil {
		return Sale{}, err
	}
	in.Source = strings.TrimSpace(in.Source)
	if in.UserID == "" || in.Source == "" || len(in.Source) > 32 || in.SoldAt.IsZero() {
		return Sale{}, ErrInvalidInput
	}
	if in.ExternalID != nil && (*in.ExternalID == "" || len(*in.ExternalID) > 200) {
		return Sale{}, ErrInvalidInput
	}
	now := s.now().UTC().Truncate(time.Millisecond)
	sale := Sale{
		ID: uuid.NewString(), UserID: in.UserID, AmountCents: in.AmountCents, Source: in.Source,
		ExternalID: in.ExternalID, PaymentMethod: in.PaymentMethod, Transcription: in.Transcription,
		Status: StatusCompleted, SoldAt: in.SoldAt.UTC().Truncate(time.Millisecond), CreatedAt: now, UpdatedAt: now,
	}
	var debtorID *string
	if in.DebtorName != nil {
		id, name, err := fiado.EnsureDebtor(ctx, q, in.UserID, *in.DebtorName, now)
		if err != nil {
			return Sale{}, err
		}
		debtorID, sale.Debtor = &id, &DebtorRef{ID: id, Name: name}
	}
	_, err := q.ExecContext(ctx, `INSERT INTO sales(`+saleCols+`, debtor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
		sale.ID, sale.UserID, sale.AmountCents, sale.Source, sale.ExternalID, sale.PaymentMethod, sale.Transcription,
		sale.Status, database.FormatTime(sale.SoldAt), database.FormatTime(now), database.FormatTime(now), debtorID)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return Sale{}, ErrDuplicate
		}
		return Sale{}, err
	}
	return sale, nil
}

// ManualInput é um lançamento manual (D-18). OperationID é o UUID gerado no aparelho
// e vira external_id: a chave UNIQUE(user_id, source, external_id) garante 1 venda.
type ManualInput struct {
	UserID      string
	OperationID string // canônico (validado pelo chamador)
	AmountCents int64
	SoldAt      time.Time
	DebtorName  *string // nil = recebida na hora
}

// FindManual devolve a venda manual do usuário com esse operation_id, no estado ATUAL.
func (s *Service) FindManual(ctx context.Context, userID, operationID string) (Sale, error) {
	return scanSale(s.DB.QueryRowContext(ctx,
		`SELECT `+saleSelect+` FROM sales WHERE user_id = ? AND source = ? AND external_id = ?`,
		userID, SourceManual, operationID))
}

// RegisterManual cria a venda manual de forma idempotente. created=false quando o
// operation_id já existia: devolve a venda existente no estado ATUAL (editada ou
// cancelada continua assim; nunca reverte), mesmo que o valor reenviado seja outro.
// Concorrência: inserções simultâneas do mesmo UUID colidem no UNIQUE e a perdedora
// devolve a vencedora.
func (s *Service) RegisterManual(ctx context.Context, in ManualInput) (Sale, bool, error) {
	if existing, err := s.FindManual(ctx, in.UserID, in.OperationID); err == nil {
		return existing, false, nil
	} else if !errors.Is(err, ErrNotFound) {
		return Sale{}, false, err
	}
	ext := in.OperationID
	sale, err := s.Register(ctx, RegisterSaleInput{
		UserID: in.UserID, AmountCents: in.AmountCents, Source: SourceManual, ExternalID: &ext, SoldAt: in.SoldAt,
		DebtorName: in.DebtorName,
	})
	if errors.Is(err, ErrDuplicate) {
		existing, ferr := s.FindManual(ctx, in.UserID, in.OperationID)
		if ferr != nil {
			return Sale{}, false, ferr
		}
		return existing, false, nil
	}
	if err != nil {
		return Sale{}, false, err
	}
	return sale, true, nil
}

// Get devolve a venda do usuário; venda de outro usuário é indistinguível de inexistente.
func (s *Service) Get(ctx context.Context, userID, id string) (Sale, error) {
	return s.GetTx(ctx, s.DB, userID, id)
}

// GetTx como Get, usando q.
func (s *Service) GetTx(ctx context.Context, q Querier, userID, id string) (Sale, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Sale{}, ErrNotFound
	}
	return scanSale(q.QueryRowContext(ctx, `SELECT `+saleSelect+` FROM sales WHERE id = ? AND user_id = ?`, id, userID))
}

// UpdateAmount corrige o valor de uma venda `completed`, preservando sold_at e transcrição.
func (s *Service) UpdateAmount(ctx context.Context, userID, id string, cents int64) (Sale, error) {
	if err := s.ValidateAmount(cents); err != nil {
		return Sale{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Sale{}, err
	}
	defer tx.Rollback()
	sale, err := s.GetTx(ctx, tx, userID, id)
	if err != nil {
		return Sale{}, err
	}
	if sale.Status != StatusCompleted {
		return Sale{}, ErrCanceled
	}
	if sale.AmountCents != cents {
		now := s.now().UTC().Truncate(time.Millisecond)
		if _, err := tx.ExecContext(ctx, `UPDATE sales SET amount_cents = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'completed'`,
			cents, database.FormatTime(now), id, userID); err != nil {
			return Sale{}, err
		}
		sale.AmountCents, sale.UpdatedAt = cents, now
	}
	return sale, tx.Commit()
}

// Cancel cancela logicamente. Idempotente: cancelar uma venda já cancelada devolve o estado atual.
func (s *Service) Cancel(ctx context.Context, userID, id string) (Sale, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Sale{}, err
	}
	defer tx.Rollback()
	sale, err := s.GetTx(ctx, tx, userID, id)
	if err != nil {
		return Sale{}, err
	}
	if sale.Status == StatusCanceled {
		return sale, nil
	}
	now := s.now().UTC().Truncate(time.Millisecond)
	if _, err := tx.ExecContext(ctx, `UPDATE sales SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
		database.FormatTime(now), database.FormatTime(now), id, userID); err != nil {
		return Sale{}, err
	}
	sale.Status, sale.CanceledAt, sale.UpdatedAt = StatusCanceled, &now, now
	return sale, tx.Commit()
}

// ListFilter filtra a listagem. From/To formam o intervalo semiaberto [From, To) em sold_at.
type ListFilter struct {
	From, To *time.Time
	Status   string // "" = todos; completed | canceled
	Cursor   string
	Limit    int
}

// Page é uma página de vendas ordenada por sold_at DESC, id DESC.
type Page struct {
	Sales      []Sale
	NextCursor string
}

func encodeCursor(s Sale) string {
	return base64.RawURLEncoding.EncodeToString([]byte(database.FormatTime(s.SoldAt) + "|" + s.ID))
}

func decodeCursor(c string) (string, string, error) {
	b, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return "", "", ErrInvalidCursor
	}
	ts, id, ok := strings.Cut(string(b), "|")
	if !ok {
		return "", "", ErrInvalidCursor
	}
	if _, err := database.ParseTime(ts); err != nil {
		return "", "", ErrInvalidCursor
	}
	if _, err := uuid.Parse(id); err != nil {
		return "", "", ErrInvalidCursor
	}
	return ts, id, nil
}

// List lista as vendas do usuário com paginação por cursor (keyset).
func (s *Service) List(ctx context.Context, userID string, f ListFilter) (Page, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = DefaultPageSize
	}
	if limit > MaxPageSize {
		limit = MaxPageSize
	}
	where := []string{"user_id = ?"}
	args := []any{userID}
	switch f.Status {
	case "":
	case StatusCompleted, StatusCanceled:
		where = append(where, "status = ?")
		args = append(args, f.Status)
	default:
		return Page{}, fmt.Errorf("%w: status", ErrInvalidInput)
	}
	if f.From != nil {
		where = append(where, "sold_at >= ?")
		args = append(args, database.FormatTime(*f.From))
	}
	if f.To != nil {
		where = append(where, "sold_at < ?")
		args = append(args, database.FormatTime(*f.To))
	}
	if f.Cursor != "" {
		ts, id, err := decodeCursor(f.Cursor)
		if err != nil {
			return Page{}, err
		}
		where = append(where, "(sold_at < ? OR (sold_at = ? AND id < ?))")
		args = append(args, ts, ts, id)
	}
	args = append(args, limit+1)
	rows, err := s.DB.QueryContext(ctx, `SELECT `+saleSelect+` FROM sales WHERE `+strings.Join(where, " AND ")+
		` ORDER BY sold_at DESC, id DESC LIMIT ?`, args...)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	var out []Sale
	for rows.Next() {
		sale, err := scanSale(rows)
		if err != nil {
			return Page{}, err
		}
		out = append(out, sale)
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}
	p := Page{Sales: out}
	if len(out) > limit {
		p.Sales = out[:limit]
		p.NextCursor = encodeCursor(p.Sales[limit-1])
	}
	if p.Sales == nil {
		p.Sales = []Sale{}
	}
	return p, nil
}

// Point é o mínimo necessário para agregação de relatórios.
type Point struct {
	AmountCents int64
	SoldAt      time.Time
}

// CompletedBetween devolve as vendas `completed` do usuário em [start, end).
func (s *Service) CompletedBetween(ctx context.Context, userID string, start, end time.Time) ([]Point, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT amount_cents, sold_at FROM sales
		WHERE user_id = ? AND status = 'completed' AND sold_at >= ? AND sold_at < ? ORDER BY sold_at`,
		userID, database.FormatTime(start), database.FormatTime(end))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Point
	for rows.Next() {
		var p Point
		var ts string
		if err := rows.Scan(&p.AmountCents, &ts); err != nil {
			return nil, err
		}
		if p.SoldAt, err = database.ParseTime(ts); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
