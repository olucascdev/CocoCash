package sales

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/migrations"
)

func setup(t *testing.T) (*Service, *sql.DB, string, string) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	ctx := context.Background()
	if err := database.Migrate(ctx, db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	ids := []string{uuid.NewString(), uuid.NewString()}
	for i, id := range ids {
		if _, err := db.Exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES (?,?,?,?,?)`,
			id, []string{"a@x.com", "b@x.com"}[i], "U", "$argon2id$x", database.FormatTime(time.Now())); err != nil {
			t.Fatal(err)
		}
	}
	return &Service{DB: db, MaxCents: 1_000_000}, db, ids[0], ids[1]
}

func str(s string) *string { return &s }

func TestRegisterEditCancelTotals(t *testing.T) {
	ctx := context.Background()
	s, _, u1, u2 := setup(t)
	base := time.Date(2026, 12, 14, 15, 0, 0, 0, time.UTC)
	var ids []string
	for i, c := range []int64{1500, 500, 3000} {
		sale, err := s.Register(ctx, RegisterSaleInput{UserID: u1, AmountCents: c, Source: SourceVoice,
			SoldAt: base.Add(time.Duration(i) * time.Minute), Transcription: str("t")})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, sale.ID)
	}
	total := func() (int64, int) {
		pts, err := s.CompletedBetween(ctx, u1, base.Add(-time.Hour), base.Add(time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		var sum int64
		for _, p := range pts {
			sum += p.AmountCents
		}
		return sum, len(pts)
	}
	if sum, n := total(); sum != 5000 || n != 3 {
		t.Fatalf("total=%d n=%d", sum, n)
	}
	edited, err := s.UpdateAmount(ctx, u1, ids[0], 1000)
	if err != nil {
		t.Fatal(err)
	}
	if !edited.SoldAt.Equal(base) || edited.Transcription == nil || *edited.Transcription != "t" {
		t.Fatal("edição deve preservar sold_at e transcrição")
	}
	if sum, _ := total(); sum != 4500 {
		t.Fatalf("após edição total=%d", sum)
	}
	if _, err := s.Cancel(ctx, u1, ids[1]); err != nil {
		t.Fatal(err)
	}
	again, err := s.Cancel(ctx, u1, ids[1])
	if err != nil || again.Status != StatusCanceled || again.CanceledAt == nil {
		t.Fatalf("cancelamento idempotente: %v", err)
	}
	if sum, n := total(); sum != 4000 || n != 2 {
		t.Fatalf("após cancelamento total=%d n=%d", sum, n)
	}
	if _, err := s.UpdateAmount(ctx, u1, ids[1], 700); !errors.Is(err, ErrCanceled) {
		t.Fatalf("editar cancelada: %v", err)
	}
	// Isolamento
	if _, err := s.Get(ctx, u2, ids[0]); !errors.Is(err, ErrNotFound) {
		t.Fatal("outro usuário leu venda")
	}
	if _, err := s.UpdateAmount(ctx, u2, ids[0], 1); !errors.Is(err, ErrNotFound) {
		t.Fatal("outro usuário editou venda")
	}
	if _, err := s.Cancel(ctx, u2, ids[0]); !errors.Is(err, ErrNotFound) {
		t.Fatal("outro usuário cancelou venda")
	}
	if _, err := s.Get(ctx, u1, "nao-uuid"); !errors.Is(err, ErrNotFound) {
		t.Fatal("id inválido deveria ser not found")
	}
}

func TestValidation(t *testing.T) {
	ctx := context.Background()
	s, _, u1, _ := setup(t)
	now := time.Now()
	for _, c := range []int64{0, -1, 1_000_001} {
		if _, err := s.Register(ctx, RegisterSaleInput{UserID: u1, AmountCents: c, Source: SourceVoice, SoldAt: now}); !errors.Is(err, ErrInvalidAmount) {
			t.Fatalf("%d aceito: %v", c, err)
		}
	}
	if _, err := s.Register(ctx, RegisterSaleInput{UserID: u1, AmountCents: 1, Source: "", SoldAt: now}); !errors.Is(err, ErrInvalidInput) {
		t.Fatal("source vazio aceito")
	}
	if _, err := s.Register(ctx, RegisterSaleInput{UserID: u1, AmountCents: 1_000_000, Source: SourceVoice, SoldAt: now}); err != nil {
		t.Fatalf("limite superior: %v", err)
	}
	// Origem futura com external_id: única por (user, source, external_id); nenhuma integração ativa.
	in := RegisterSaleInput{UserID: u1, AmountCents: 100, Source: "ton", ExternalID: str("tx-1"), PaymentMethod: str("pix"), SoldAt: now}
	if _, err := s.Register(ctx, in); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Register(ctx, in); !errors.Is(err, ErrDuplicate) {
		t.Fatalf("external_id duplicado: %v", err)
	}
}

func TestListPagination(t *testing.T) {
	ctx := context.Background()
	s, _, u1, u2 := setup(t)
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 7; i++ {
		// dois com o mesmo sold_at para testar desempate por id
		ts := base.Add(time.Duration(i/2) * time.Hour)
		if _, err := s.Register(ctx, RegisterSaleInput{UserID: u1, AmountCents: int64(100 + i), Source: SourceVoice, SoldAt: ts}); err != nil {
			t.Fatal(err)
		}
	}
	s.Register(ctx, RegisterSaleInput{UserID: u2, AmountCents: 999, Source: SourceVoice, SoldAt: base})
	seen := map[string]bool{}
	cursor := ""
	var prev *Sale
	pages := 0
	for {
		p, err := s.List(ctx, u1, ListFilter{Cursor: cursor, Limit: 3})
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for i := range p.Sales {
			sale := p.Sales[i]
			if seen[sale.ID] || sale.UserID != u1 {
				t.Fatal("duplicado ou de outro usuário")
			}
			seen[sale.ID] = true
			if prev != nil && (sale.SoldAt.After(prev.SoldAt) || (sale.SoldAt.Equal(prev.SoldAt) && sale.ID > prev.ID)) {
				t.Fatal("ordem incorreta")
			}
			prev = &sale
		}
		if p.NextCursor == "" {
			break
		}
		cursor = p.NextCursor
	}
	if len(seen) != 7 || pages != 3 {
		t.Fatalf("seen=%d pages=%d", len(seen), pages)
	}
	from, to := base.Add(time.Hour), base.Add(2*time.Hour)
	p, _ := s.List(ctx, u1, ListFilter{From: &from, To: &to})
	if len(p.Sales) != 2 {
		t.Fatalf("filtro [from,to): %d", len(p.Sales))
	}
	if _, err := s.List(ctx, u1, ListFilter{Cursor: "@@"}); !errors.Is(err, ErrInvalidCursor) {
		t.Fatal("cursor inválido aceito")
	}
	if _, err := s.List(ctx, u1, ListFilter{Status: "x"}); !errors.Is(err, ErrInvalidInput) {
		t.Fatal("status inválido aceito")
	}
}
