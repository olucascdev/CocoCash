package httpapi

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/cococash/backend/internal/auth"
)

func (e *env) exec(query string, args ...any) {
	e.t.Helper()
	if _, err := e.deps.DB.Exec(query, args...); err != nil {
		e.t.Fatal(err)
	}
}

func (c *client) write(method, path string) resp {
	c.e.t.Helper()
	return c.do(method, path, strings.NewReader(`{}`), "application/json")
}

var writeRoutes = [][2]string{
	{"POST", "/api/v1/voice"},
	{"POST", "/api/v1/voice/x/resolve"},
	{"POST", "/api/v1/sales"},
	{"PATCH", "/api/v1/sales/x"},
	{"POST", "/api/v1/sales/x/cancel"},
	{"POST", "/api/v1/fiado/debtors"},
	{"POST", "/api/v1/fiado/receipts"},
	{"POST", "/api/v1/fiado/receipts/x/cancel"},
	{"POST", "/api/v1/expenses"},
	{"PATCH", "/api/v1/expenses/x"},
	{"POST", "/api/v1/expenses/x/cancel"},
	{"PUT", "/api/v1/coconuts/count"},
}

func TestBlockedAccount(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	// Relógio do teste: 2026-12-14 em São Paulo.
	cases := []struct {
		name    string
		set     string
		blocked bool
	}{
		{"manual, mesmo isento", `blocked_at = '2026-12-01T00:00:00.000Z', billing_exempt = 1, due_date = NULL`, true},
		{"vencida", `blocked_at = NULL, billing_exempt = 0, due_date = '2026-12-13'`, true},
		{"vence hoje", `blocked_at = NULL, billing_exempt = 0, due_date = '2026-12-14'`, false},
		{"isenta vencida", `blocked_at = NULL, billing_exempt = 1, due_date = '2020-01-01'`, false},
	}
	for _, tc := range cases {
		e.exec(`UPDATE users SET ` + tc.set)
		for _, rt := range writeRoutes {
			r := c.write(rt[0], rt[1])
			if got := r.errCode() == "account_blocked"; got != tc.blocked {
				t.Errorf("%s: %s %s = %d %s", tc.name, rt[0], rt[1], r.status, r.errCode())
			}
		}
		if r := c.do("GET", "/api/v1/sales", nil, ""); r.status != 200 {
			t.Errorf("%s: leitura bloqueada: %d", tc.name, r.status)
		}
		if r := c.write("POST", "/api/v1/voice/x/discard"); r.errCode() == "account_blocked" {
			t.Errorf("%s: discard bloqueado", tc.name)
		}
	}
}

func TestRoleEpochAndLastSeen(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	seen := func() (s string) {
		if err := e.deps.DB.QueryRow(`SELECT COALESCE(last_seen_at, '') FROM users WHERE email = 'a@example.com'`).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	start := e.clock.now()
	c.do("GET", "/api/v1/auth/me", nil, "")
	first := seen()
	e.clock.set(start.Add(4 * time.Minute))
	c.do("GET", "/api/v1/auth/me", nil, "")
	if first == "" || seen() != first {
		t.Fatalf("last_seen_at antes de 5 min: %q -> %q", first, seen())
	}
	e.clock.set(start.Add(6 * time.Minute))
	c.do("GET", "/api/v1/auth/me", nil, "")
	if seen() == first {
		t.Fatal("last_seen_at não avançou após 5 min")
	}

	e.exec(`UPDATE users SET role = 'admin'`)
	for _, p := range []string{"/api/v1/sales", "/api/v1/reports/summary", "/api/v1/voice/reviews", "/api/v1/fiado"} {
		if r := c.do("GET", p, nil, ""); r.status != 403 || r.errCode() != "forbidden" {
			t.Errorf("admin em %s: %d %s", p, r.status, r.errCode())
		}
	}

	e.exec(`UPDATE users SET role = 'client', session_epoch = 1`)
	if r := c.do("GET", "/api/v1/auth/me", nil, ""); r.status != 401 || r.errCode() != "unauthenticated" {
		t.Fatalf("época antiga: %d %s", r.status, r.errCode())
	}
}

func TestBillingInProfile(t *testing.T) {
	e := newEnv(t)
	e.exec(`UPDATE users SET billing_exempt = 0, due_date = '2026-12-17', monthly_fee_cents = 5000`)
	c := e.client()
	c.login("a@example.com")
	bill := func() map[string]any {
		r := c.do("GET", "/api/v1/auth/me", nil, "")
		b, _ := r.body["user"].(map[string]any)["billing"].(map[string]any)
		return b
	}
	b := bill()
	if b["blocked"] != false || b["reason"] != nil || b["due_date"] != "2026-12-17" || num(b["days_until_due"]) != 3 {
		t.Fatalf("billing: %v", b)
	}
	e.exec(`UPDATE users SET due_date = '2026-12-13'`)
	if b = bill(); b["blocked"] != true || b["reason"] != "overdue" {
		t.Fatalf("vencida: %v", b)
	}
	e.exec(`UPDATE users SET role = 'admin'`)
	if b = bill(); b != nil {
		t.Fatalf("admin com billing: %v", b)
	}
}

// Reset de senha entre a rotação e a emissão: nada sobrevive.
func TestPasswordResetDuringRefresh(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	e.rebuild(func(d *Deps) {
		d.AfterRotate = func() {
			if err := auth.SetPassword(context.Background(), d.DB, "a@example.com", "nova-senha-456", e.clock.now()); err != nil {
				t.Error(err)
			}
		}
	})
	before := c.cookie(cookieAccess)
	e.clock.set(e.clock.now().Add(time.Second))
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 401 || r.errCode() != "refresh_invalid" {
		t.Fatalf("refresh: %d %s", r.status, r.raw)
	}
	if after := c.cookie(cookieAccess); after != "" && after != before {
		t.Fatal("access token novo emitido")
	}
	if r := c.do("GET", "/api/v1/auth/me", nil, ""); r.status != 401 {
		t.Fatalf("sessão sobreviveu: %d", r.status)
	}
}
