package httpapi

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func expenseBody(category string, cents int, date string, quantity any) map[string]any {
	return map[string]any{"operation_id": uuid.NewString(), "category": category, "amount_cents": cents, "spent_on": date, "quantity": quantity}
}

func (c *client) spend(category string, cents int, date string, quantity any) resp {
	c.e.t.Helper()
	r := c.json("POST", "/api/v1/expenses", expenseBody(category, cents, date, quantity))
	if r.status != 201 {
		c.e.t.Fatalf("despesa: %d %s", r.status, r.raw)
	}
	return r
}

func (c *client) sell(cents int, at string) {
	c.e.t.Helper()
	r := c.json("POST", "/api/v1/sales", map[string]any{"operation_id": uuid.NewString(), "sold_at": at, "amount_cents": cents})
	if r.status != 201 {
		c.e.t.Fatalf("venda: %d %s", r.status, r.raw)
	}
}

func (c *client) left(date string, remaining int) {
	c.e.t.Helper()
	if r := c.json("PUT", "/api/v1/coconuts/count", map[string]any{"date": date, "remaining": remaining}); r.status != 200 {
		c.e.t.Fatalf("contagem: %d %s", r.status, r.raw)
	}
}

func (c *client) reportFor(period, date string) resp {
	c.e.t.Helper()
	r := c.do("GET", "/api/v1/reports?period="+period+"&date="+date, nil, "")
	if r.status != 200 {
		c.e.t.Fatalf("relatório: %d %s", r.status, r.raw)
	}
	return r
}

// Categoria digitada é guardada como veio, sem cadastro.
func TestExpenseCustomCategory(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	r := c.spend("  Gelo   em barra ", 700, "2026-12-14", nil)
	if field(r, "expense", "category") != "Gelo em barra" {
		t.Fatalf("categoria: %s", r.raw)
	}
}

// Relógio dos testes: segunda, 2026-12-14, 15h em São Paulo.
func TestExpensesFlow(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")

	body := expenseBody("garrafas", 30000, "2026-12-14", nil)
	first := c.json("POST", "/api/v1/expenses", body)
	again := c.json("POST", "/api/v1/expenses", body)
	id := field(first, "expense", "id").(string)
	if first.status != 201 || again.status != 200 || field(again, "expense", "id") != id {
		t.Fatalf("reenvio: %s / %s", first.raw, again.raw)
	}
	c.spend("cigarro", 1200, "2026-12-14", nil)
	old := c.spend("limpeza", 5000, "2026-12-13", nil) // domingo: semana anterior, mesmo mês
	c.sell(50000, "2026-12-14T17:00:00Z")

	for period, want := range map[string]int64{"day": 31200, "week": 31200, "month": 36200} {
		r := c.reportFor(period, "2026-12-14")
		l := c.do("GET", "/api/v1/expenses?period="+period+"&date=2026-12-14", nil, "")
		s := c.do("GET", "/api/v1/reports/summary", nil, "")
		if num(r.body["expenses_cents"]) != want || num(r.body["net_cents"]) != 50000-want ||
			num(l.body["total_cents"]) != want || num(field(s, period, "expenses_cents")) != want || num(field(s, period, "net_cents")) != 50000-want {
			t.Errorf("%s: %s / %s / %s", period, r.raw, l.raw, s.raw)
		}
	}

	// Edição troca a data e o valor; cancelada sai da soma e fica na lista.
	edit := map[string]any{"category": "garrafas", "amount_cents": 20000, "spent_on": "2026-12-14", "quantity": 100, "note": " 500  ml "}
	if r := c.json("PATCH", "/api/v1/expenses/"+id, edit); r.status != 200 || field(r, "expense", "note") != "500 ml" {
		t.Fatalf("editar: %d %s", r.status, r.raw)
	}
	oldID := field(old, "expense", "id").(string)
	for range 2 {
		if r := c.json("POST", "/api/v1/expenses/"+oldID+"/cancel", nil); r.status != 200 || field(r, "expense", "canceled_at") == nil {
			t.Fatalf("cancelar: %d %s", r.status, r.raw)
		}
	}
	if r := c.json("PATCH", "/api/v1/expenses/"+oldID, edit); r.errCode() != "expense_canceled" {
		t.Fatalf("editar cancelada: %d %s", r.status, r.raw)
	}
	l := c.do("GET", "/api/v1/expenses?period=month&date=2026-12-14", nil, "")
	if num(l.body["total_cents"]) != 21200 || len(l.body["items"].([]any)) != 3 {
		t.Fatalf("lista: %s", l.raw)
	}
}

func TestExpenseValidation(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	today := "2026-12-14"
	for name, tc := range map[string]struct {
		body map[string]any
		code string
	}{
		"sem categoria":   {expenseBody("   ", 100, today, nil), "invalid_request"},
		"categoria longa": {expenseBody(strings.Repeat("a", 41), 100, today, nil), "invalid_request"},
		"valor zero":      {expenseBody("outros", 0, today, nil), "invalid_amount"},
		"valor alto":      {expenseBody("outros", 1_000_001, today, nil), "invalid_amount"},
		"coco sem quant.": {expenseBody("coco", 100, today, nil), "invalid_quantity"},
		"quantidade zero": {expenseBody("sacolas", 100, today, 0), "invalid_quantity"},
		"futuro":          {expenseBody("outros", 100, "2026-12-15", nil), "invalid_date"},
		"antiga demais":   {expenseBody("outros", 100, "2026-09-14", nil), "invalid_date"},
		"data torta":      {expenseBody("outros", 100, "14/12/2026", nil), "invalid_date"},
	} {
		if r := c.json("POST", "/api/v1/expenses", tc.body); r.errCode() != tc.code {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}
	for _, body := range []map[string]any{{"date": today}, {"date": today, "remaining": -1}, {"date": "2026-12-15", "remaining": 1}} {
		if r := c.json("PUT", "/api/v1/coconuts/count", body); r.status < 400 || r.status >= 500 {
			t.Errorf("contagem %v: %d %s", body, r.status, r.raw)
		}
	}
}

func TestCoconutAverage(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	check := func(when, period, date, basis string, used, average int64) {
		t.Helper()
		r := c.reportFor(period, date)
		co, _ := r.body["coconuts"].(map[string]any)
		if co == nil || co["basis"] != basis || num(co["used"]) != used || num(co["average_cents"]) != average {
			t.Errorf("%s: %s", when, r.raw)
		}
	}
	if r := c.reportFor("day", "2026-12-14"); r.body["coconuts"] != nil {
		t.Errorf("sem cocos: %s", r.raw)
	}

	// O exemplo do vendedor: comprou 200 e vendeu R$ 1.500.
	c.spend("coco", 40000, "2026-12-14", 200)
	c.sell(150000, "2026-12-14T17:00:00Z")
	check("só compra", "day", "2026-12-14", "purchase", 200, 750)

	// Sobraram 50: saíram 150.
	c.left("2026-12-14", 60)
	c.left("2026-12-14", 50) // recontagem substitui
	check("primeira contagem", "day", "2026-12-14", "count", 150, 1000)

	// Dia seguinte sem compra: usa a sobra de ontem.
	e.clock.set(time.Date(2026, 12, 15, 18, 0, 0, 0, time.UTC))
	c.login("a@example.com")
	c.sell(32000, "2026-12-15T17:00:00Z")
	c.left("2026-12-15", 10)
	check("dia seguinte", "day", "2026-12-15", "count", 40, 800)
	check("semana", "week", "2026-12-15", "count", 190, 958)

	// Contagem maior que o estoque: avisa e não inventa média pela contagem.
	c.left("2026-12-15", 500)
	r := c.reportFor("day", "2026-12-15")
	if field(r, "coconuts", "mismatch") != true || num(field(r, "coconuts", "average_cents")) != 0 {
		t.Errorf("divergência: %s", r.raw)
	}
}

// Quem já tinha cocos antes de usar o app conta primeiro e compra depois.
func TestCoconutAverageStartsFromFirstCount(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	c.left("2026-12-11", 30)
	c.spend("coco", 20000, "2026-12-12", 100)
	c.sell(90000, "2026-12-13T17:00:00Z")
	c.left("2026-12-13", 40)
	r := c.reportFor("month", "2026-12-14")
	if num(field(r, "coconuts", "used")) != 90 || num(field(r, "coconuts", "average_cents")) != 1000 || field(r, "coconuts", "from") != "2026-12-12" {
		t.Errorf("média: %s", r.raw)
	}
}

func TestExpensesIsolation(t *testing.T) {
	e := newEnv(t)
	a, b := e.client(), e.client()
	a.login("a@example.com")
	b.login("b@example.com")
	body := expenseBody("coco", 4321, "2026-12-14", 7)
	r := a.json("POST", "/api/v1/expenses", body)
	id := field(r, "expense", "id").(string)
	a.left("2026-12-14", 3)

	edit := map[string]any{"category": "outros", "amount_cents": 1, "spent_on": "2026-12-14"}
	if r := b.json("PATCH", "/api/v1/expenses/"+id, edit); r.status != 404 {
		t.Errorf("editar: %d", r.status)
	}
	if r := b.json("POST", "/api/v1/expenses/"+id+"/cancel", nil); r.status != 404 {
		t.Errorf("cancelar: %d", r.status)
	}
	if r := b.do("GET", "/api/v1/expenses/operation/"+body["operation_id"].(string), nil, ""); r.status != 404 {
		t.Errorf("consulta: %d", r.status)
	}
	l := b.do("GET", "/api/v1/expenses", nil, "")
	if num(l.body["total_cents"]) != 0 || strings.Contains(l.raw, id) || l.body["last_count"] != nil {
		t.Errorf("lista: %s", l.raw)
	}
	if r := b.reportFor("day", "2026-12-14"); num(r.body["expenses_cents"]) != 0 || r.body["coconuts"] != nil {
		t.Errorf("relatório: %s", r.raw)
	}
	if r := b.json("POST", "/api/v1/expenses", body); r.status != 201 {
		t.Errorf("mesmo UUID em outra conta: %d %s", r.status, r.raw)
	}
	if r := a.do("GET", "/api/v1/expenses", nil, ""); num(r.body["total_cents"]) != 4321 {
		t.Errorf("despesa de A alterada: %s", r.raw)
	}
}
