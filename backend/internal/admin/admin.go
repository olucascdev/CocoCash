// Package admin implementa o cadastro e a cobrança de clientes pelo administrador.
// Só alcança usuários com role='client' e nunca lê vendas.
package admin

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"math/big"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/billing"
	"github.com/cococash/backend/internal/database"
)

var (
	ErrDueDateRequired = errors.New("vencimento obrigatório para cliente não isento")
	ErrInvalidClient   = errors.New("cadastro inválido")
)

const maxFeeCents = 100_000_000

// Client é o cadastro visto pelo administrador.
type Client struct {
	ID              string  `json:"id"`
	Login           string  `json:"login"`
	Name            string  `json:"name"`
	Phone           *string `json:"phone"`
	City            *string `json:"city"`
	MonthlyFeeCents int64   `json:"monthly_fee_cents"`
	DueDate         *string `json:"due_date"`
	BillingExempt   bool    `json:"billing_exempt"`
	Blocked         bool    `json:"blocked"`
	Reason          *string `json:"reason"`
	LastSeenAt      *string `json:"last_seen_at"`
	CreatedAt       string  `json:"created_at"`
}

// NewClient é a entrada do cadastro.
type NewClient struct {
	Login           string              `json:"login"`
	Name            string              `json:"name"`
	Phone           string              `json:"phone"`
	City            string              `json:"city"`
	MonthlyFeeCents int64               `json:"monthly_fee_cents"`
	BillingExempt   bool                `json:"billing_exempt"`
	DueDate         string              `json:"due_date"`
	Payment         *billing.NewPayment `json:"payment"`
}

// Patch altera somente os campos presentes.
type Patch struct {
	Login           *string `json:"login"`
	Name            *string `json:"name"`
	Phone           *string `json:"phone"`
	City            *string `json:"city"`
	MonthlyFeeCents *int64  `json:"monthly_fee_cents"`
	BillingExempt   *bool   `json:"billing_exempt"`
	DueDate         *string `json:"due_date"`
}

// Overview é o resumo do painel.
type Overview struct {
	ClientsTotal           int      `json:"clients_total"`
	ClientsActive          int      `json:"clients_active"`
	ClientsBlocked         int      `json:"clients_blocked"`
	RecurringCents         int64    `json:"recurring_cents"`
	DueThisMonthCents      int64    `json:"due_this_month_cents"`
	ReceivedThisMonthCents int64    `json:"received_this_month_cents"`
	Overdue                []Client `json:"overdue"`
	DueSoon                []Client `json:"due_soon"`
}

// Service reúne as operações do administrador.
type Service struct {
	DB  *sql.DB
	Now func() time.Time
	Loc *time.Location
}

func (s Service) today() string { return billing.Today(s.Now(), s.Loc) }

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func (s Service) clients(ctx context.Context, q querier, id string) ([]Client, error) {
	query := `SELECT id, email, name, phone, city, monthly_fee_cents, due_date, billing_exempt, blocked_at IS NOT NULL,
		last_seen_at, created_at FROM users WHERE role = 'client'`
	var args []any
	if id != "" {
		query, args = query+` AND id = ?`, append(args, id)
	}
	rows, err := q.QueryContext(ctx, query+` ORDER BY name COLLATE NOCASE, id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := s.today()
	out := []Client{}
	for rows.Next() {
		var c Client
		var manual bool
		if err := rows.Scan(&c.ID, &c.Login, &c.Name, &c.Phone, &c.City, &c.MonthlyFeeCents, &c.DueDate,
			&c.BillingExempt, &manual, &c.LastSeenAt, &c.CreatedAt); err != nil {
			return nil, err
		}
		a := billing.Account{Blocked: manual, Exempt: c.BillingExempt}
		if c.DueDate != nil {
			a.DueDate = *c.DueDate
		}
		if r := a.Reason(today); r != "" {
			c.Blocked, c.Reason = true, &r
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// List devolve todos os clientes, por nome.
func (s Service) List(ctx context.Context) ([]Client, error) { return s.clients(ctx, s.DB, "") }

// Get devolve um cliente; id de administrador é billing.ErrNotFound.
func (s Service) Get(ctx context.Context, id string) (Client, error) {
	if id == "" {
		return Client{}, billing.ErrNotFound
	}
	list, err := s.clients(ctx, s.DB, id)
	if err != nil {
		return Client{}, err
	}
	if len(list) == 0 {
		return Client{}, billing.ErrNotFound
	}
	return list[0], nil
}

// Payments devolve o histórico de pagamentos do cliente.
func (s Service) Payments(ctx context.Context, id string) ([]billing.Payment, error) {
	return billing.Payments(ctx, s.DB, id)
}

// Preview calcula o vencimento de um pagamento sem gravar.
func (s Service) Preview(ctx context.Context, clientID, dueDate string, months int, paidAt string) (string, error) {
	return billing.Preview(ctx, s.DB, clientID, dueDate, months, paidAt, s.today())
}

func validText(name, phone, city string, fee int64) bool {
	return name != "" && len(name) <= 100 && len(phone) <= 30 && len(city) <= 100 && fee >= 0 && fee <= maxFeeCents
}

func (s Service) inTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func requireDueDate(ctx context.Context, tx *sql.Tx, id string) error {
	var missing bool
	if err := tx.QueryRowContext(ctx, `SELECT billing_exempt = 0 AND due_date IS NULL FROM users WHERE id = ?`, id).Scan(&missing); err != nil {
		return err
	}
	if missing {
		return ErrDueDateRequired
	}
	return nil
}

func loginError(err error) error {
	if err != nil && strings.Contains(err.Error(), "UNIQUE") {
		return auth.ErrEmailTaken
	}
	return err
}

// Create cadastra o cliente, com vencimento e pagamento inicial opcionais, e devolve a
// senha gerada. Ela não é gravada em claro nem pode ser consultada depois.
func (s Service) Create(ctx context.Context, in NewClient) (Client, string, error) {
	login, err := auth.NormalizeLogin(in.Login)
	if err != nil {
		return Client{}, "", err
	}
	name, phone, city := strings.TrimSpace(in.Name), strings.TrimSpace(in.Phone), strings.TrimSpace(in.City)
	if !validText(name, phone, city, in.MonthlyFeeCents) {
		return Client{}, "", ErrInvalidClient
	}
	password, err := newPassword()
	if err != nil {
		return Client{}, "", err
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return Client{}, "", err
	}
	id, now := uuid.NewString(), s.Now()
	err = s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users(id, email, name, password_hash, created_at, role, phone, city,
			monthly_fee_cents, billing_exempt) VALUES (?, ?, ?, ?, ?, 'client', NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
			id, login, name, hash, database.FormatTime(now), phone, city, in.MonthlyFeeCents, in.BillingExempt); err != nil {
			return loginError(err)
		}
		if in.DueDate != "" {
			if err := billing.SetDueDate(ctx, tx, id, in.DueDate); err != nil {
				return err
			}
		}
		if in.Payment != nil {
			p := *in.Payment
			if p.ID == "" { // no cadastro, o reenvio já é barrado pelo login repetido
				p.ID = uuid.NewString()
			}
			if _, _, err := billing.AddPayment(ctx, tx, id, p, s.today(), now); err != nil {
				return err
			}
		}
		return requireDueDate(ctx, tx, id)
	})
	if err != nil {
		return Client{}, "", err
	}
	c, err := s.Get(ctx, id)
	return c, password, err
}

// Update altera o cadastro. Um vencimento diferente do atual vira a nova base do cálculo.
func (s Service) Update(ctx context.Context, id string, p Patch) (Client, error) {
	err := s.inTx(ctx, func(tx *sql.Tx) error {
		var login, name, phone, city, due string
		var fee int64
		var exempt bool
		err := tx.QueryRowContext(ctx, `SELECT email, name, COALESCE(phone, ''), COALESCE(city, ''), monthly_fee_cents,
			billing_exempt, COALESCE(due_date, '') FROM users WHERE id = ? AND role = 'client'`, id).
			Scan(&login, &name, &phone, &city, &fee, &exempt, &due)
		if errors.Is(err, sql.ErrNoRows) {
			return billing.ErrNotFound
		}
		if err != nil {
			return err
		}
		if p.Login != nil {
			if login, err = auth.NormalizeLogin(*p.Login); err != nil {
				return err
			}
		}
		if p.Name != nil {
			name = strings.TrimSpace(*p.Name)
		}
		if p.Phone != nil {
			phone = strings.TrimSpace(*p.Phone)
		}
		if p.City != nil {
			city = strings.TrimSpace(*p.City)
		}
		if p.MonthlyFeeCents != nil {
			fee = *p.MonthlyFeeCents
		}
		if p.BillingExempt != nil {
			exempt = *p.BillingExempt
		}
		if !validText(name, phone, city, fee) {
			return ErrInvalidClient
		}
		if _, err := tx.ExecContext(ctx, `UPDATE users SET email = ?, name = ?, phone = NULLIF(?, ''), city = NULLIF(?, ''),
			monthly_fee_cents = ?, billing_exempt = ? WHERE id = ?`, login, name, phone, city, fee, exempt, id); err != nil {
			return loginError(err)
		}
		if p.DueDate != nil && *p.DueDate != due {
			if err := billing.SetDueDate(ctx, tx, id, *p.DueDate); err != nil {
				return err
			}
		}
		return requireDueDate(ctx, tx, id)
	})
	if err != nil {
		return Client{}, err
	}
	return s.Get(ctx, id)
}

// SetBlocked bloqueia ou desbloqueia manualmente (idempotente).
func (s Service) SetBlocked(ctx context.Context, id string, blocked bool) (Client, error) {
	var at any
	if blocked {
		at = database.FormatTime(s.Now())
	}
	// Bloquear de novo mantém a data do primeiro bloqueio.
	res, err := s.DB.ExecContext(ctx, `UPDATE users SET blocked_at = CASE WHEN ?1 IS NULL THEN NULL ELSE COALESCE(blocked_at, ?1) END
		WHERE id = ?2 AND role = 'client'`, at, id)
	if err != nil {
		return Client{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Client{}, billing.ErrNotFound
	}
	return s.Get(ctx, id)
}

// ResetPassword gera uma senha nova e encerra as sessões do cliente.
func (s Service) ResetPassword(ctx context.Context, id string) (string, error) {
	password, err := newPassword()
	if err != nil {
		return "", err
	}
	if err := auth.SetClientPassword(ctx, s.DB, id, password, s.Now()); err != nil {
		return "", err
	}
	return password, nil
}

// AddPayment registra um pagamento; created = false indica reenvio do mesmo id.
func (s Service) AddPayment(ctx context.Context, clientID string, in billing.NewPayment) (p billing.Payment, c Client, created bool, err error) {
	err = s.inTx(ctx, func(tx *sql.Tx) (err error) {
		p, created, err = billing.AddPayment(ctx, tx, clientID, in, s.today(), s.Now())
		return err
	})
	if err != nil {
		return p, c, false, err
	}
	c, err = s.Get(ctx, clientID)
	return p, c, created, err
}

// CancelPayment cancela um pagamento (idempotente).
func (s Service) CancelPayment(ctx context.Context, paymentID string) (p billing.Payment, c Client, err error) {
	var clientID string
	err = s.inTx(ctx, func(tx *sql.Tx) (err error) {
		p, clientID, err = billing.CancelPayment(ctx, tx, paymentID, s.Now())
		return err
	})
	if err != nil {
		return p, c, err
	}
	c, err = s.Get(ctx, clientID)
	return p, c, err
}

// Overview resume a carteira. Vencimentos consideram apenas clientes não isentos.
func (s Service) Overview(ctx context.Context) (Overview, error) {
	o := Overview{Overdue: []Client{}, DueSoon: []Client{}}
	clients, err := s.List(ctx)
	if err != nil {
		return o, err
	}
	today := s.today()
	month := today[:7]
	for _, c := range clients {
		o.ClientsTotal++
		if c.Blocked {
			o.ClientsBlocked++
		} else {
			o.ClientsActive++
		}
		if c.BillingExempt {
			continue
		}
		if !c.Blocked {
			o.RecurringCents += c.MonthlyFeeCents
		}
		if c.DueDate == nil {
			continue
		}
		if strings.HasPrefix(*c.DueDate, month) {
			o.DueThisMonthCents += c.MonthlyFeeCents
		}
		if days, ok := billing.DaysUntil(today, *c.DueDate); ok {
			switch {
			case days < 0:
				o.Overdue = append(o.Overdue, c)
			case days <= 7:
				o.DueSoon = append(o.DueSoon, c)
			}
		}
	}
	err = s.DB.QueryRowContext(ctx, `SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p JOIN users u ON u.id = p.user_id
		WHERE u.role = 'client' AND p.canceled_at IS NULL AND substr(p.paid_at, 1, 7) = ?`, month).Scan(&o.ReceivedThisMonthCents)
	return o, err
}

// Sem caracteres parecidos (0/o, 1/l/i): a senha é ditada ou digitada no celular.
const passwordAlphabet = "abcdefghjkmnpqrstuvwxyz23456789"

// newPassword gera uma senha xxxx-xxxx-xxxx.
func newPassword() (string, error) {
	var b strings.Builder
	for i := range 12 {
		if i > 0 && i%4 == 0 {
			b.WriteByte('-')
		}
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(passwordAlphabet))))
		if err != nil {
			return "", err
		}
		b.WriteByte(passwordAlphabet[n.Int64()])
	}
	return b.String(), nil
}
