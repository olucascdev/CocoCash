package billing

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

const today = "2026-12-14"

type fixture struct {
	t  *testing.T
	db *sql.DB
}

func setup(t *testing.T, due string) fixture {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "b.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(context.Background(), db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	f := fixture{t, db}
	if _, err := db.Exec(`INSERT INTO users(id, email, name, password_hash, created_at, billing_exempt)
		VALUES ('u', 'u@x.com', 'U', '$argon2id$x', '2026-01-01T00:00:00.000Z', 0)`); err != nil {
		t.Fatal(err)
	}
	f.tx(func(tx *sql.Tx) error { return SetDueDate(context.Background(), tx, "u", due) })
	return f
}

func (f fixture) tx(fn func(*sql.Tx) error) {
	f.t.Helper()
	tx, err := f.db.Begin()
	if err != nil {
		f.t.Fatal(err)
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		f.t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		f.t.Fatal(err)
	}
}

func (f fixture) pay(months int, paidAt string) (p Payment) {
	f.t.Helper()
	f.tx(func(tx *sql.Tx) (err error) {
		p, _, err = AddPayment(context.Background(), tx, "u", NewPayment{ID: uuid.NewString(), Months: months, AmountCents: 100, PaidAt: paidAt}, today, time.Now())
		return err
	})
	return p
}

func (f fixture) cancel(id string) {
	f.t.Helper()
	f.tx(func(tx *sql.Tx) error {
		_, _, err := CancelPayment(context.Background(), tx, id, time.Now())
		return err
	})
}

func (f fixture) due(want string) {
	f.t.Helper()
	var got string
	if err := f.db.QueryRow(`SELECT COALESCE(due_date, '') FROM users WHERE id = 'u'`).Scan(&got); err != nil {
		f.t.Fatal(err)
	}
	if got != want {
		f.t.Fatalf("due_date = %q, esperado %q", got, want)
	}
}

func TestMonthEndKeepsAnchor(t *testing.T) {
	f := setup(t, "2027-01-31")
	f.pay(1, "2026-12-01")
	f.due("2027-02-28")
	f.pay(1, "2026-12-01")
	f.due("2027-03-31")
}

func TestEarlyAndLatePayment(t *testing.T) {
	f := setup(t, "2026-12-20")
	f.pay(3, "2026-12-10") // adiantado: soma no vencimento
	f.due("2027-03-20")

	f = setup(t, "2026-11-05")
	f.pay(1, "2026-12-10") // vencido: soma na data do pagamento
	f.due("2027-01-10")

	f = setup(t, "2026-12-10")
	f.pay(1, "2026-12-10") // no dia do vencimento conta como em dia
	f.due("2027-01-10")
}

func TestCancelInTheMiddle(t *testing.T) {
	f := setup(t, "2026-10-31")
	f.pay(1, "2026-10-30")
	second := f.pay(1, "2026-11-30")
	third := f.pay(1, "2026-12-01")
	f.due("2027-01-31")
	f.cancel(second.ID)
	f.due("2027-01-01") // o terceiro passou a ser atrasado em relação a 30/11
	f.cancel(second.ID) // idempotente
	f.due("2027-01-01")
	ps, err := Payments(context.Background(), f.db, "u")
	if err != nil || len(ps) != 3 || ps[0].ID != third.ID || ps[0].CoversUntil != "2027-01-01" || ps[1].CanceledAt == nil {
		t.Fatalf("%v %+v", err, ps)
	}
}

func TestManualEditAndCancel(t *testing.T) {
	f := setup(t, "2026-12-01")
	old := f.pay(1, "2026-11-20")
	f.tx(func(tx *sql.Tx) error { return SetDueDate(context.Background(), tx, "u", "2027-05-15") })
	f.due("2027-05-15")
	p := f.pay(1, "2026-12-14")
	f.due("2027-06-15")
	f.cancel(old.ID) // anterior à base: não mexe no vencimento
	f.due("2027-06-15")
	f.cancel(p.ID)
	f.due("2027-05-15")
}

func TestNoDueDateAndValidation(t *testing.T) {
	f := setup(t, "")
	p := f.pay(1, "2026-12-01")
	f.due("2027-01-01")
	f.cancel(p.ID)
	f.due("2026-12-01")

	ctx := context.Background()
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	in := NewPayment{ID: uuid.NewString(), Months: 1, PaidAt: "2026-12-15"}
	if _, _, err := AddPayment(ctx, tx, "u", in, today, time.Now()); !errors.Is(err, ErrInvalidDate) {
		t.Fatalf("futuro: %v", err)
	}
	in.PaidAt, in.Months = "", 0
	if _, _, err := AddPayment(ctx, tx, "u", in, today, time.Now()); !errors.Is(err, ErrInvalidPayment) {
		t.Fatalf("meses: %v", err)
	}
	if got, err := Preview(ctx, tx, "u", "", 2, "", today); err != nil || got != "2027-02-14" {
		t.Fatalf("preview: %q %v", got, err)
	}
}
