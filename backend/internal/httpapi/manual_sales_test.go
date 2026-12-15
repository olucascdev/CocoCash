package httpapi

import (
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

const manualSoldAt = "2026-12-14T14:30:00-03:00"

func (c *client) manual(op string, cents any) resp {
	return c.json("POST", "/api/v1/sales", map[string]any{"operation_id": op, "sold_at": manualSoldAt, "amount_cents": cents})
}

func saleOf(r resp) map[string]any {
	s, _ := r.body["sale"].(map[string]any)
	return s
}

func TestManualSaleIdempotent(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	op := uuid.NewString()

	r := c.manual(op, 1500)
	s := saleOf(r)
	if r.status != 201 || s["source"] != "manual" || s["external_id"] != op || num(s["amount_cents"]) != 1500 ||
		s["status"] != "completed" || s["transcription"] != nil || s["sold_at"] != "2026-12-14T17:30:00.000Z" {
		t.Fatalf("criação %d %s", r.status, r.raw)
	}
	id := s["id"]

	// reenvio idêntico → 200, mesma venda
	if r2 := c.manual(op, 1500); r2.status != 200 || saleOf(r2)["id"] != id {
		t.Fatalf("reenvio %d %s", r2.status, r2.raw)
	}
	// mesmo UUID com outro valor → devolve a existente, sem alterar
	if r3 := c.manual(op, 9900); r3.status != 200 || saleOf(r3)["id"] != id || num(saleOf(r3)["amount_cents"]) != 1500 {
		t.Fatalf("valor diferente %d %s", r3.status, r3.raw)
	}
	// reenvio após edição e cancelamento devolve o estado ATUAL, sem reverter
	if p := c.json("PATCH", "/api/v1/sales/"+id.(string), map[string]any{"amount_cents": 2000}); p.status != 200 {
		t.Fatalf("patch %d %s", p.status, p.raw)
	}
	if r4 := c.manual(op, 1500); r4.status != 200 || num(saleOf(r4)["amount_cents"]) != 2000 {
		t.Fatalf("após edição %d %s", r4.status, r4.raw)
	}
	if x := c.json("POST", "/api/v1/sales/"+id.(string)+"/cancel", nil); x.status != 200 {
		t.Fatalf("cancel %d %s", x.status, x.raw)
	}
	if r5 := c.manual(op, 1500); r5.status != 200 || saleOf(r5)["status"] != "canceled" {
		t.Fatalf("após cancelamento %d %s", r5.status, r5.raw)
	}
	// reenvio tardio (sold_at já fora da janela) ainda é reconhecido
	if r6 := c.json("POST", "/api/v1/sales", map[string]any{"operation_id": op, "sold_at": "2020-01-01T00:00:00Z", "amount_cents": 1500}); r6.status != 200 {
		t.Fatalf("reenvio tardio %d %s", r6.status, r6.raw)
	}
	if e.countSales() != 1 {
		t.Fatalf("vendas = %d", e.countSales())
	}

	// entra nos totais e na listagem como qualquer venda
	op2 := uuid.NewString()
	c.manual(op2, 700)
	sum := c.json("GET", "/api/v1/reports/summary?date=2026-12-14", nil)
	if day := sum.body["day"].(map[string]any); num(day["total_cents"]) != 700 {
		t.Fatalf("summary %s", sum.raw)
	}
	list := c.json("GET", "/api/v1/sales?date=2026-12-14", nil)
	if !strings.Contains(list.raw, `"source":"manual"`) {
		t.Fatalf("listagem %s", list.raw)
	}
}

func TestManualSaleConcurrent(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	op := uuid.NewString()
	var wg sync.WaitGroup
	var created, ok atomic.Int64
	ids := sync.Map{}
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := c.manual(op, 1500)
			switch r.status {
			case 201:
				created.Add(1)
			case 200:
				ok.Add(1)
			default:
				t.Errorf("status %d %s", r.status, r.raw)
				return
			}
			ids.Store(saleOf(r)["id"], true)
		}()
	}
	wg.Wait()
	n := 0
	ids.Range(func(any, any) bool { n++; return true })
	if created.Load() != 1 || ok.Load() != 7 || e.countSales() != 1 || n != 1 {
		t.Fatalf("created=%d ok=%d sales=%d ids=%d", created.Load(), ok.Load(), e.countSales(), n)
	}
}

func TestManualSaleIsolation(t *testing.T) {
	e := newEnv(t)
	a, b := e.client(), e.client()
	a.login("a@example.com")
	b.login("b@example.com")
	op := uuid.NewString()
	ra := a.manual(op, 1500)
	// mesmo UUID em outra conta: venda própria, nunca a do outro usuário
	rb := b.manual(op, 300)
	if ra.status != 201 || rb.status != 201 || saleOf(ra)["id"] == saleOf(rb)["id"] || num(saleOf(rb)["amount_cents"]) != 300 {
		t.Fatalf("isolamento %d %s / %d %s", ra.status, ra.raw, rb.status, rb.raw)
	}
	// consulta por operation_id é por conta
	if g := a.json("GET", "/api/v1/sales/manual/"+op, nil); g.status != 200 || saleOf(g)["id"] != saleOf(ra)["id"] {
		t.Fatalf("lookup a %d %s", g.status, g.raw)
	}
	if g := b.json("GET", "/api/v1/sales/manual/"+op, nil); g.status != 200 || saleOf(g)["id"] != saleOf(rb)["id"] {
		t.Fatalf("lookup b %d %s", g.status, g.raw)
	}
	if g := a.json("GET", "/api/v1/sales/manual/"+uuid.NewString(), nil); g.status != 404 || g.errCode() != "not_found" {
		t.Fatalf("lookup inexistente %d %s", g.status, g.raw)
	}
	if g := a.json("GET", "/api/v1/sales/manual/nao-uuid", nil); g.status != 404 {
		t.Fatalf("lookup inválido %d %s", g.status, g.raw)
	}
	if g := b.json("GET", "/api/v1/sales/"+saleOf(ra)["id"].(string), nil); g.status != 404 {
		t.Fatalf("b vê venda de a: %d", g.status)
	}
	if again := a.manual(op, 1500); num(saleOf(again)["amount_cents"]) != 1500 || saleOf(again)["id"] != saleOf(ra)["id"] {
		t.Fatalf("a recebeu venda de b: %s", again.raw)
	}
}

func TestManualSaleValidationAndSecurity(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	cases := []struct {
		name   string
		body   map[string]any
		status int
		code   string
	}{
		{"zero", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt, "amount_cents": 0}, 422, "invalid_amount"},
		{"negativo", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt, "amount_cents": -100}, 422, "invalid_amount"},
		{"acima do máximo", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt, "amount_cents": 1_000_001}, 422, "invalid_amount"},
		{"fracionado", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt, "amount_cents": 15.5}, 400, "invalid_request"},
		{"texto", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt, "amount_cents": "1500"}, 400, "invalid_request"},
		{"sem valor", map[string]any{"operation_id": uuid.NewString(), "sold_at": manualSoldAt}, 400, "invalid_request"},
		{"uuid inválido", map[string]any{"operation_id": "abc", "sold_at": manualSoldAt, "amount_cents": 100}, 400, "invalid_operation_id"},
		{"uuid nulo", map[string]any{"operation_id": "00000000-0000-0000-0000-000000000000", "sold_at": manualSoldAt, "amount_cents": 100}, 400, "invalid_operation_id"},
		{"sold_at sem offset", map[string]any{"operation_id": uuid.NewString(), "sold_at": "2026-12-14T14:30:00", "amount_cents": 100}, 422, "invalid_sold_at"},
		{"sold_at futuro", map[string]any{"operation_id": uuid.NewString(), "sold_at": "2026-12-15T18:00:00Z", "amount_cents": 100}, 422, "invalid_sold_at"},
	}
	for _, tc := range cases {
		r := c.json("POST", "/api/v1/sales", tc.body)
		if r.status != tc.status || r.errCode() != tc.code {
			t.Errorf("%s: %d %s", tc.name, r.status, r.raw)
		}
	}
	if r := c.manual(uuid.NewString(), 1_000_000); r.status != 201 {
		t.Errorf("máximo exato: %d %s", r.status, r.raw)
	}
	if r := c.manual(uuid.NewString(), 1); r.status != 201 {
		t.Errorf("mínimo: %d %s", r.status, r.raw)
	}

	// CSRF: sem X-CSRF-Token → 403, nada gravado
	before := e.countSales()
	noCSRF := *c
	noCSRF.csr = false
	if r := noCSRF.manual(uuid.NewString(), 100); r.status != 403 || r.errCode() != "csrf_failed" {
		t.Errorf("csrf %d %s", r.status, r.raw)
	}
	// Origin estranha → 403
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/sales", strings.NewReader(`{"operation_id":"`+uuid.NewString()+`","sold_at":"`+manualSoldAt+`","amount_cents":100}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("X-CSRF-Token", c.cookie("cc_csrf"))
	if res, err := c.hc.Do(req); err != nil || res.StatusCode != 403 {
		t.Errorf("origin %v %v", err, res)
	}
	// sem sessão → 401
	anon := e.client()
	if r := anon.manual(uuid.NewString(), 100); r.status != 401 {
		t.Errorf("anon %d", r.status)
	}
	if e.countSales() != before {
		t.Fatal("requisição rejeitada gravou venda")
	}
}
