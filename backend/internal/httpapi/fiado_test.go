package httpapi

import (
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
)

const fiadoAt = "2026-12-14T17:00:00Z"

func (c *client) fiadoSale(name string, cents int) resp {
	return c.json("POST", "/api/v1/sales", map[string]any{"operation_id": uuid.NewString(), "sold_at": fiadoAt,
		"amount_cents": cents, "debtor_name": name})
}

func (c *client) receive(opID, name string, cents int) resp {
	return c.json("POST", "/api/v1/fiado/receipts", map[string]any{"operation_id": opID, "debtor_name": name,
		"amount_cents": cents, "received_at": fiadoAt})
}

func (c *client) receivable() (total, reportTotal int64) {
	c.e.t.Helper()
	f := c.do("GET", "/api/v1/fiado", nil, "")
	s := c.do("GET", "/api/v1/reports/summary", nil, "")
	r := c.do("GET", "/api/v1/reports?period=day&date=2026-12-14", nil, "")
	if num(s.body["receivable_cents"]) != num(f.body["total_cents"]) || num(r.body["receivable_cents"]) != num(f.body["total_cents"]) {
		c.e.t.Fatalf("receivable divergente: %s / %s / %s", f.raw, s.raw, r.raw)
	}
	return num(f.body["total_cents"]), num(r.body["total_cents"])
}

func TestFiadoFlow(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")

	first := c.fiadoSale("  Dona   Maria ", 3000)
	second := c.fiadoSale("dona maria", 2000)
	if first.status != 201 || second.status != 201 {
		t.Fatalf("vendas: %s %s", first.raw, second.raw)
	}
	debtorID := sale(first)["debtor"].(map[string]any)["id"].(string)
	if sale(second)["debtor"].(map[string]any)["id"] != debtorID || sale(second)["debtor"].(map[string]any)["name"] != "Dona Maria" {
		t.Fatalf("devedor duplicado: %s", second.raw)
	}
	// Reenvio da venda não duplica a dívida.
	op := uuid.NewString()
	body := map[string]any{"operation_id": op, "sold_at": fiadoAt, "amount_cents": 500, "debtor_name": "João"}
	c.json("POST", "/api/v1/sales", body)
	if r := c.json("POST", "/api/v1/sales", body); r.status != 200 {
		t.Fatalf("reenvio: %d", r.status)
	}
	if total, sold := c.receivable(); total != 5500 || sold != 5500 {
		t.Fatalf("total %d vendido %d", total, sold)
	}
	if r := c.fiadoSale("   ", 100); r.status != 400 {
		t.Fatalf("nome vazio: %d %s", r.status, r.raw)
	}

	payOp := uuid.NewString()
	paid := c.receive(payOp, "DONA MARIA", 1000)
	again := c.receive(payOp, "DONA MARIA", 1000)
	if paid.status != 201 || again.status != 200 || num(field(again, "debtor", "balance_cents")) != 4000 {
		t.Fatalf("recebimento: %s / %s", paid.raw, again.raw)
	}
	// Receber não soma de novo no dia.
	if total, sold := c.receivable(); total != 4500 || sold != 5500 {
		t.Fatalf("após receber: %d %d", total, sold)
	}
	if r := c.receive(uuid.NewString(), "Dona Maria", 4001); r.status != 422 || r.errCode() != "amount_exceeds_debt" {
		t.Fatalf("acima da dívida: %d %s", r.status, r.raw)
	}
	if r := c.receive(uuid.NewString(), "Ninguém", 1); r.status != 404 {
		t.Fatalf("nome inexistente: %d %s", r.status, r.raw)
	}

	// Vendas canceladas depois do recebimento: saldo negativo aparece como 0.
	for _, s := range []resp{first, second} {
		c.json("POST", "/api/v1/sales/"+sale(s)["id"].(string)+"/cancel", nil)
	}
	st := c.do("GET", "/api/v1/fiado/"+debtorID, nil, "")
	if num(field(st, "debtor", "balance_cents")) != 0 || len(st.body["entries"].([]any)) != 3 {
		t.Fatalf("extrato: %s", st.raw)
	}
	if total, _ := c.receivable(); total != 500 {
		t.Fatalf("negativo abateu outro devedor: %d", total)
	}

	receiptID := field(paid, "receipt", "id").(string)
	for range 2 {
		r := c.json("POST", "/api/v1/fiado/receipts/"+receiptID+"/cancel", nil)
		if r.status != 200 || field(r, "receipt", "canceled_at") == nil {
			t.Fatalf("cancelar: %d %s", r.status, r.raw)
		}
	}
	if r := c.do("GET", "/api/v1/fiado/receipts/"+payOp, nil, ""); r.status != 200 || field(r, "receipt", "id") != receiptID {
		t.Fatalf("consulta: %d %s", r.status, r.raw)
	}
}

func TestConcurrentReceipts(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	c.fiadoSale("Zé", 1000)
	var wg sync.WaitGroup
	status := make([]int, 6)
	for i := range status {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status[i] = c.receive(uuid.NewString(), "Zé", 600).status
		}()
	}
	wg.Wait()
	created := 0
	for _, s := range status {
		if s == 201 {
			created++
		} else if s != 422 {
			t.Errorf("status %d", s)
		}
	}
	if total, _ := c.receivable(); created != 1 || total != 400 {
		t.Fatalf("aceitos %d, saldo %d", created, total)
	}
}

func (c *client) newDebtor(name string) resp {
	return c.json("POST", "/api/v1/fiado/debtors", map[string]any{"name": name})
}

func TestCreateDebtor(t *testing.T) {
	e := newEnv(t)
	a := e.client()
	a.login("a@example.com")

	first := a.newDebtor("  Dona   Maria ")
	if first.status != 201 || first.body["created"] != true || field(first, "debtor", "name") != "Dona Maria" ||
		num(field(first, "debtor", "balance_cents")) != 0 {
		t.Fatalf("cria: %d %s", first.status, first.raw)
	}
	id := field(first, "debtor", "id")
	// Venda depois, com o mesmo nome, soma no mesmo cadastro.
	s := a.fiadoSale("DONA MARIA", 700)
	if s.status != 201 || sale(s)["debtor"].(map[string]any)["id"] != id {
		t.Fatalf("venda: %d %s", s.status, s.raw)
	}
	again := a.newDebtor("dona    MARIA")
	if again.status != 200 || again.body["created"] != false || field(again, "debtor", "id") != id ||
		field(again, "debtor", "name") != "Dona Maria" || num(field(again, "debtor", "balance_cents")) != 700 {
		t.Fatalf("repetido: %d %s", again.status, again.raw)
	}
	if l := a.do("GET", "/api/v1/fiado", nil, ""); len(l.body["debtors"].([]any)) != 1 || num(l.body["total_cents"]) != 700 {
		t.Fatalf("lista: %s", l.raw)
	}
	for _, name := range []string{"", "   ", strings.Repeat("á", 61)} {
		if r := a.newDebtor(name); r.status != 400 || r.errCode() != "invalid_request" {
			t.Fatalf("nome %q: %d %s", name, r.status, r.raw)
		}
	}

	b := e.client()
	b.login("b@example.com")
	other := b.newDebtor("Dona Maria")
	if other.status != 201 || field(other, "debtor", "id") == id || num(field(other, "debtor", "balance_cents")) != 0 {
		t.Fatalf("isolamento: %d %s", other.status, other.raw)
	}
}

func TestConcurrentCreateDebtor(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	var wg sync.WaitGroup
	res := make([]resp, 6)
	for i := range res {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res[i] = c.newDebtor("Zé")
		}()
	}
	wg.Wait()
	created := 0
	for _, r := range res {
		if r.status == 201 {
			created++
		} else if r.status != 200 || field(r, "debtor", "id") == nil {
			t.Errorf("resposta: %d %s", r.status, r.raw)
		}
	}
	if created != 1 {
		t.Fatalf("criados %d", created)
	}
}
