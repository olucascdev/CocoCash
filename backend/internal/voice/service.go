package voice

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/sales"
)

var (
	// ErrOperationNotFound: operação inexistente para este usuário (também usado para
	// operações de outro usuário em consultas/resoluções, sem revelar existência).
	ErrOperationNotFound = errors.New("operação não encontrada")
	// ErrOperationConflict: o UUID enviado já pertence a outro usuário (POST /voice).
	ErrOperationConflict = errors.New("identificador de operação em conflito")
	// ErrOperationDiscarded: tentativa de resolver uma gravação descartada.
	ErrOperationDiscarded = errors.New("operação descartada")
	// ErrOperationAccepted: tentativa de descartar uma gravação que já virou venda.
	ErrOperationAccepted  = errors.New("operação já registrada como venda")
	ErrInvalidOperationID = errors.New("operation_id inválido")
	ErrInvalidSoldAt      = errors.New("sold_at inválido")
)

// maxStoredTranscription limita o tamanho persistido da transcrição.
const maxStoredTranscription = 2000

// Operation é uma gravação de voz e seu resultado persistido.
type Operation struct {
	ID            string
	UserID        string
	SoldAt        time.Time
	Status        string
	SaleID        *string
	Transcription *string
	Reason        *string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	// Sale é o estado ATUAL da venda vinculada (pode ter sido editada/cancelada).
	Sale *sales.Sale
}

// Service persiste operações de voz de forma idempotente.
type Service struct {
	DB     *sql.DB
	Sales  *sales.Service
	Parser Parser
	Now    func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// ParseOperationID valida o UUID do cliente e devolve sua forma canônica.
func ParseOperationID(id string) (string, error) {
	u, err := uuid.Parse(strings.TrimSpace(id))
	if err != nil || u == uuid.Nil {
		return "", ErrInvalidOperationID
	}
	return u.String(), nil
}

// ValidateSoldAt (D-11): RFC3339 com offset; rejeita futuro além de futureTol e passado além de maxAge.
func ValidateSoldAt(raw string, now time.Time, futureTol, maxAge time.Duration) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 64 {
		return time.Time{}, ErrInvalidSoldAt
	}
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, ErrInvalidSoldAt
	}
	if t.After(now.Add(futureTol)) || t.Before(now.Add(-maxAge)) {
		return time.Time{}, ErrInvalidSoldAt
	}
	return t.UTC().Truncate(time.Millisecond), nil
}

const opCols = `id, user_id, sold_at, status, sale_id, transcription, reason, created_at, updated_at`

func scanOp(r *sql.Row) (Operation, error) {
	var o Operation
	var sold, created, updated string
	var saleID, tr, reason sql.NullString
	if err := r.Scan(&o.ID, &o.UserID, &sold, &o.Status, &saleID, &tr, &reason, &created, &updated); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Operation{}, ErrOperationNotFound
		}
		return Operation{}, err
	}
	ptr := func(n sql.NullString) *string {
		if !n.Valid {
			return nil
		}
		v := n.String
		return &v
	}
	o.SaleID, o.Transcription, o.Reason = ptr(saleID), ptr(tr), ptr(reason)
	o.SoldAt, _ = database.ParseTime(sold)
	o.CreatedAt, _ = database.ParseTime(created)
	o.UpdatedAt, _ = database.ParseTime(updated)
	return o, nil
}

// load lê a operação por ID (de qualquer usuário) e anexa a venda atual.
func (s *Service) load(ctx context.Context, q sales.Querier, id string) (Operation, error) {
	o, err := scanOp(q.QueryRowContext(ctx, `SELECT `+opCols+` FROM voice_operations WHERE id = ?`, id))
	if err != nil {
		return Operation{}, err
	}
	if o.SaleID != nil {
		sale, err := s.Sales.GetTx(ctx, q, o.UserID, *o.SaleID)
		if err != nil {
			return Operation{}, err
		}
		o.Sale = &sale
	}
	return o, nil
}

// Lookup devolve a operação do usuário. Operação de outro usuário → ErrOperationConflict
// (para que o POST /voice não reprocesse nem revele dados); o chamador HTTP de consulta
// deve mapear ambos para 404 quando apropriado.
func (s *Service) Lookup(ctx context.Context, userID, id string) (Operation, error) {
	o, err := s.load(ctx, s.DB, id)
	if err != nil {
		return Operation{}, err
	}
	if o.UserID != userID {
		return Operation{}, ErrOperationConflict
	}
	return o, nil
}

// Get é como Lookup, mas operação de outro usuário é indistinguível de inexistente.
func (s *Service) Get(ctx context.Context, userID, id string) (Operation, error) {
	o, err := s.Lookup(ctx, userID, id)
	if errors.Is(err, ErrOperationConflict) {
		return Operation{}, ErrOperationNotFound
	}
	return o, err
}

func truncate(s string) string {
	s = strings.TrimSpace(s)
	if len(s) <= maxStoredTranscription {
		return s
	}
	// corta em fronteira de rune
	cut := maxStoredTranscription
	for cut > 0 && !utf8Start(s[cut]) {
		cut--
	}
	return s[:cut]
}

func utf8Start(b byte) bool { return b&0xC0 != 0x80 }

// RecordInput é o resultado de uma transcrição bem-sucedida a persistir.
type RecordInput struct {
	UserID        string
	OperationID   string
	SoldAt        time.Time
	Transcription string
}

// Record interpreta a transcrição e persiste, em uma transação curta (BEGIN IMMEDIATE),
// a operação e, se aceita, a venda vinculada. Se o UUID já existir para o mesmo usuário,
// devolve a operação existente (created=false) com a venda em seu estado ATUAL — nunca
// reverte edição/cancelamento. UUID de outro usuário → ErrOperationConflict.
func (s *Service) Record(ctx context.Context, in RecordInput) (Operation, bool, error) {
	id, err := ParseOperationID(in.OperationID)
	if err != nil {
		return Operation{}, false, err
	}
	text := truncate(in.Transcription)
	res := s.Parser.Parse(text)

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Operation{}, false, err
	}
	defer tx.Rollback()

	existing, err := s.load(ctx, tx, id)
	switch {
	case err == nil:
		if existing.UserID != in.UserID {
			return Operation{}, false, ErrOperationConflict
		}
		return existing, false, nil
	case !errors.Is(err, ErrOperationNotFound):
		return Operation{}, false, err
	}

	now := s.now().UTC().Truncate(time.Millisecond)
	soldAt := in.SoldAt.UTC().Truncate(time.Millisecond)
	op := Operation{ID: id, UserID: in.UserID, SoldAt: soldAt, CreatedAt: now, UpdatedAt: now}
	if text != "" {
		op.Transcription = &text
	}
	if res.Status == StatusAccepted && res.AmountCents != nil {
		sale, err := s.Sales.RegisterTx(ctx, tx, sales.RegisterSaleInput{
			UserID: in.UserID, AmountCents: *res.AmountCents, Source: sales.SourceVoice,
			SoldAt: soldAt, Transcription: op.Transcription,
		})
		switch {
		case err == nil:
			op.Status, op.SaleID, op.Sale = StatusAccepted, &sale.ID, &sale
		case errors.Is(err, sales.ErrInvalidAmount):
			reason := ReasonOutOfRange
			op.Status, op.Reason = StatusNeedsReview, &reason
		default:
			return Operation{}, false, err
		}
	} else {
		reason := res.Reason
		if text == "" {
			reason = ReasonNoSpeech
		} else if reason == "" {
			reason = ReasonAmountMissing
		}
		op.Status, op.Reason = StatusNeedsReview, &reason
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO voice_operations(`+opCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		op.ID, op.UserID, database.FormatTime(op.SoldAt), op.Status, op.SaleID, op.Transcription, op.Reason,
		database.FormatTime(now), database.FormatTime(now)); err != nil {
		return Operation{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return Operation{}, false, err
	}
	return op, true, nil
}

// Resolve confirma/corrige o valor de uma operação em revisão, criando UMA venda vinculada.
// Idempotente: se já aceita, devolve a operação e a venda atual (created=false), ignorando o valor.
func (s *Service) Resolve(ctx context.Context, userID, id string, cents int64) (Operation, bool, error) {
	id, err := ParseOperationID(id)
	if err != nil {
		return Operation{}, false, ErrOperationNotFound
	}
	if err := s.Sales.ValidateAmount(cents); err != nil {
		return Operation{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Operation{}, false, err
	}
	defer tx.Rollback()
	op, err := s.load(ctx, tx, id)
	if err != nil {
		return Operation{}, false, err
	}
	if op.UserID != userID {
		return Operation{}, false, ErrOperationNotFound
	}
	switch op.Status {
	case StatusAccepted:
		return op, false, nil
	case StatusDiscarded:
		return Operation{}, false, ErrOperationDiscarded
	}
	sale, err := s.Sales.RegisterTx(ctx, tx, sales.RegisterSaleInput{
		UserID: userID, AmountCents: cents, Source: sales.SourceVoice, SoldAt: op.SoldAt, Transcription: op.Transcription,
	})
	if err != nil {
		return Operation{}, false, err
	}
	now := s.now().UTC().Truncate(time.Millisecond)
	res, err := tx.ExecContext(ctx, `UPDATE voice_operations SET status = 'accepted', sale_id = ?, updated_at = ?
		WHERE id = ? AND user_id = ? AND status = 'needs_review'`, sale.ID, database.FormatTime(now), id, userID)
	if err != nil {
		return Operation{}, false, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return Operation{}, false, errors.New("estado da operação mudou durante a resolução")
	}
	if err := tx.Commit(); err != nil {
		return Operation{}, false, err
	}
	op.Status, op.SaleID, op.Sale, op.UpdatedAt = StatusAccepted, &sale.ID, &sale, now
	return op, true, nil
}

// Discard descarta uma operação em revisão. Idempotente; operação aceita → ErrOperationAccepted.
func (s *Service) Discard(ctx context.Context, userID, id string) (Operation, error) {
	id, err := ParseOperationID(id)
	if err != nil {
		return Operation{}, ErrOperationNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Operation{}, err
	}
	defer tx.Rollback()
	op, err := s.load(ctx, tx, id)
	if err != nil {
		return Operation{}, err
	}
	if op.UserID != userID {
		return Operation{}, ErrOperationNotFound
	}
	switch op.Status {
	case StatusDiscarded:
		return op, nil
	case StatusAccepted:
		return Operation{}, ErrOperationAccepted
	}
	now := s.now().UTC().Truncate(time.Millisecond)
	if _, err := tx.ExecContext(ctx, `UPDATE voice_operations SET status = 'discarded', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'needs_review'`,
		database.FormatTime(now), id, userID); err != nil {
		return Operation{}, err
	}
	if err := tx.Commit(); err != nil {
		return Operation{}, err
	}
	op.Status, op.UpdatedAt = StatusDiscarded, now
	return op, nil
}

// PendingReviews lista as operações `needs_review` do usuário (mais recentes primeiro).
func (s *Service) PendingReviews(ctx context.Context, userID string, limit int) ([]Operation, error) {
	if limit <= 0 || limit > 200 {
		limit = 200
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM voice_operations WHERE user_id = ? AND status = 'needs_review'
		ORDER BY sold_at DESC, id DESC LIMIT ?`, userID, limit)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]Operation, 0, len(ids))
	for _, id := range ids {
		o, err := s.load(ctx, s.DB, id)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, nil
}

// CountPendingReviews conta revisões pendentes do usuário.
func (s *Service) CountPendingReviews(ctx context.Context, userID string) (int64, error) {
	var n int64
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM voice_operations WHERE user_id = ? AND status = 'needs_review'`, userID).Scan(&n)
	return n, err
}
