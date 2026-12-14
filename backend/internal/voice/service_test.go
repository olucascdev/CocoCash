package voice

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/sales"
	"github.com/cococash/backend/migrations"
)

func setupSvc(t *testing.T) (*Service, string, string) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(context.Background(), db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	u1, u2 := uuid.NewString(), uuid.NewString()
	for i, id := range []string{u1, u2} {
		db.Exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES (?,?,?,?,?)`,
			id, []string{"a@x.com", "b@x.com"}[i], "U", "$argon2id$x", database.FormatTime(time.Now()))
	}
	ss := &sales.Service{DB: db, MaxCents: 1_000_000}
	return &Service{DB: db, Sales: ss, Parser: Parser{MaxCents: 1_000_000}}, u1, u2
}

func countSales(t *testing.T, s *Service) int {
	var n int
	s.DB.QueryRow(`SELECT COUNT(*) FROM sales`).Scan(&n)
	return n
}

func TestRecordIdempotentNoRevert(t *testing.T) {
	ctx := context.Background()
	s, u1, u2 := setupSvc(t)
	id := uuid.NewString()
	soldAt := time.Now().Add(-time.Minute)
	op, created, err := s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: soldAt, Transcription: "quinze reais"})
	if err != nil || !created || op.Status != StatusAccepted || op.Sale == nil || op.Sale.AmountCents != 1500 {
		t.Fatalf("record: %+v %v", op, err)
	}
	// edita e reenvia: não reverte
	if _, err := s.Sales.UpdateAmount(ctx, u1, op.Sale.ID, 1000); err != nil {
		t.Fatal(err)
	}
	again, created, err := s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: soldAt, Transcription: "quinze reais"})
	if err != nil || created || again.Sale.AmountCents != 1000 {
		t.Fatalf("reenvio após edição: %+v %v", again.Sale, err)
	}
	if _, err := s.Sales.Cancel(ctx, u1, op.Sale.ID); err != nil {
		t.Fatal(err)
	}
	again, _, _ = s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: soldAt, Transcription: "quinze reais"})
	if again.Sale.Status != sales.StatusCanceled {
		t.Fatal("reenvio reverteu cancelamento")
	}
	if n := countSales(t, s); n != 1 {
		t.Fatalf("vendas=%d", n)
	}
	// outro usuário
	if _, _, err := s.Record(ctx, RecordInput{UserID: u2, OperationID: id, SoldAt: soldAt, Transcription: "dez"}); !errors.Is(err, ErrOperationConflict) {
		t.Fatalf("uuid alheio: %v", err)
	}
	if _, err := s.Get(ctx, u2, id); !errors.Is(err, ErrOperationNotFound) {
		t.Fatal("outro usuário consultou operação")
	}
}

func TestConcurrentRecord(t *testing.T) {
	ctx := context.Background()
	s, u1, _ := setupSvc(t)
	id := uuid.NewString()
	var wg sync.WaitGroup
	var mu sync.Mutex
	createdN := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, c, err := s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: time.Now(), Transcription: "quinze reais"})
			if err != nil {
				t.Error(err)
				return
			}
			if c {
				mu.Lock()
				createdN++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if createdN != 1 || countSales(t, s) != 1 {
		t.Fatalf("created=%d sales=%d", createdN, countSales(t, s))
	}
}

func TestReviewResolveDiscard(t *testing.T) {
	ctx := context.Background()
	s, u1, u2 := setupSvc(t)
	id := uuid.NewString()
	op, created, err := s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: time.Now(), Transcription: "vendi um litro"})
	if err != nil || !created || op.Status != StatusNeedsReview || op.Reason == nil || op.Sale != nil {
		t.Fatalf("review: %+v %v", op, err)
	}
	if n, _ := s.CountPendingReviews(ctx, u1); n != 1 {
		t.Fatal("pendência não contada")
	}
	if _, _, err := s.Resolve(ctx, u2, id, 1500); !errors.Is(err, ErrOperationNotFound) {
		t.Fatal("outro usuário resolveu")
	}
	if _, _, err := s.Resolve(ctx, u1, id, 0); !errors.Is(err, sales.ErrInvalidAmount) {
		t.Fatal("valor inválido aceito")
	}
	r1, c1, err := s.Resolve(ctx, u1, id, 1500)
	if err != nil || !c1 || r1.Sale == nil || r1.Sale.AmountCents != 1500 || !r1.Sale.SoldAt.Equal(op.SoldAt) {
		t.Fatalf("resolve: %+v %v", r1, err)
	}
	r2, c2, err := s.Resolve(ctx, u1, id, 9900)
	if err != nil || c2 || r2.Sale.ID != r1.Sale.ID || r2.Sale.AmountCents != 1500 {
		t.Fatalf("resolve 2x: %+v %v", r2, err)
	}
	if countSales(t, s) != 1 {
		t.Fatal("resolver 2x duplicou venda")
	}
	if _, err := s.Discard(ctx, u1, id); !errors.Is(err, ErrOperationAccepted) {
		t.Fatal("descartou operação aceita")
	}
	// descarte idempotente e reenvio não cria venda
	id2 := uuid.NewString()
	s.Record(ctx, RecordInput{UserID: u1, OperationID: id2, SoldAt: time.Now(), Transcription: ""})
	for i := 0; i < 2; i++ {
		d, err := s.Discard(ctx, u1, id2)
		if err != nil || d.Status != StatusDiscarded {
			t.Fatalf("discard %d: %v", i, err)
		}
	}
	again, created, err := s.Record(ctx, RecordInput{UserID: u1, OperationID: id2, SoldAt: time.Now(), Transcription: "quinze reais"})
	if err != nil || created || again.Status != StatusDiscarded {
		t.Fatal("reenvio de descartada virou venda")
	}
	if _, _, err := s.Resolve(ctx, u1, id2, 100); !errors.Is(err, ErrOperationDiscarded) {
		t.Fatal("resolveu descartada")
	}
	if countSales(t, s) != 1 {
		t.Fatal("venda extra")
	}
}

func TestConcurrentResolve(t *testing.T) {
	ctx := context.Background()
	s, u1, _ := setupSvc(t)
	id := uuid.NewString()
	s.Record(ctx, RecordInput{UserID: u1, OperationID: id, SoldAt: time.Now(), Transcription: "um litro"})
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, _, err := s.Resolve(ctx, u1, id, 1500); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if countSales(t, s) != 1 {
		t.Fatalf("vendas=%d", countSales(t, s))
	}
}

func TestValidateSoldAt(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	ok := []string{"2026-12-14T09:00:00-03:00", "2026-12-14T12:09:00Z", "2026-10-01T00:00:00Z"}
	for _, s := range ok {
		if _, err := ValidateSoldAt(s, now, 10*time.Minute, 2160*time.Hour); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	bad := []string{"", "2026-12-14", "2026-12-14T12:00:00", "2026-12-14T12:11:00Z", "2026-01-01T00:00:00Z", "ontem"}
	for _, s := range bad {
		if _, err := ValidateSoldAt(s, now, 10*time.Minute, 2160*time.Hour); !errors.Is(err, ErrInvalidSoldAt) {
			t.Errorf("%q aceito", s)
		}
	}
}
