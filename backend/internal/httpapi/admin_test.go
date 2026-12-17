package httpapi

import (
	"regexp"
	"testing"

	"github.com/google/uuid"
)

const adminRoot = "/api/v1/admin"

// adminRoutes: todas as rotas administrativas, para um cliente e um pagamento dados.
func adminRoutes(clientID, paymentID string) [][2]string {
	c := adminRoot + "/clients/" + clientID
	return [][2]string{
		{"GET", adminRoot + "/overview"}, {"GET", adminRoot + "/clients"}, {"POST", adminRoot + "/clients"},
		{"GET", c}, {"PATCH", c}, {"POST", c + "/block"}, {"POST", c + "/unblock"}, {"POST", c + "/password"},
		{"POST", c + "/payments"}, {"POST", adminRoot + "/payments/" + paymentID + "/cancel"},
		{"GET", adminRoot + "/due-preview?months=1"},
	}
}

func (e *env) userID(email string) (id string) {
	e.t.Helper()
	if err := e.deps.DB.QueryRow(`SELECT id FROM users WHERE email = ?`, email).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) admin() *client {
	e.t.Helper()
	e.exec(`UPDATE users SET role = 'admin' WHERE email = 'b@example.com'`)
	c := e.client()
	c.login("b@example.com")
	return c
}

func field(r resp, obj, key string) any {
	m, _ := r.body[obj].(map[string]any)
	return m[key]
}

func TestAdminForbiddenForClient(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	for _, rt := range adminRoutes(e.userID("b@example.com"), uuid.NewString()) {
		if r := c.write(rt[0], rt[1]); r.status != 403 || r.errCode() != "forbidden" {
			t.Errorf("%s %s: %d %s", rt[0], rt[1], r.status, r.errCode())
		}
	}
	anon := e.client()
	if r := anon.do("GET", adminRoot+"/clients", nil, ""); r.status != 401 {
		t.Errorf("sem sessão: %d", r.status)
	}
}

func TestAdminClientLifecycle(t *testing.T) {
	e := newEnv(t)
	adm := e.admin()

	body := map[string]any{"login": "(11) 99999-8888", "name": "Zé", "monthly_fee_cents": 5000, "billing_exempt": false}
	if r := adm.json("POST", adminRoot+"/clients", body); r.errCode() != "due_date_required" {
		t.Fatalf("sem vencimento: %d %s", r.status, r.raw)
	}
	body["due_date"] = "2026-12-20"
	r := adm.json("POST", adminRoot+"/clients", body)
	if r.status != 201 {
		t.Fatalf("criar: %d %s", r.status, r.raw)
	}
	password := r.body["password"].(string)
	if !regexp.MustCompile(`^[a-hjkmnp-z2-9]{4}(-[a-hjkmnp-z2-9]{4}){2}$`).MatchString(password) {
		t.Fatalf("senha: formato inesperado")
	}
	id := field(r, "client", "id").(string)
	if field(r, "client", "login") != "11999998888" {
		t.Fatalf("login: %s", r.raw)
	}
	if r := adm.json("POST", adminRoot+"/clients", body); r.errCode() != "login_taken" {
		t.Fatalf("repetido: %d %s", r.status, r.raw)
	}

	pay := map[string]any{"id": uuid.NewString(), "months": 3, "amount_cents": 15000}
	first := adm.json("POST", adminRoot+"/clients/"+id+"/payments", pay)
	again := adm.json("POST", adminRoot+"/clients/"+id+"/payments", pay)
	if first.status != 201 || again.status != 200 || field(again, "client", "due_date") != "2027-03-20" {
		t.Fatalf("reenvio: %d %d %s", first.status, again.status, again.raw)
	}
	got := adm.do("GET", adminRoot+"/clients/"+id, nil, "")
	if n := len(got.body["payments"].([]any)); n != 1 {
		t.Fatalf("pagamentos: %d", n)
	}
	o := adm.do("GET", adminRoot+"/overview", nil, "")
	if num(o.body["received_this_month_cents"]) != 15000 || num(o.body["recurring_cents"]) != 5000 || num(o.body["clients_total"]) != 2 {
		t.Fatalf("overview: %s", o.raw)
	}
	pv := adm.do("GET", adminRoot+"/due-preview?months=1&client_id="+id, nil, "")
	if pv.body["due_date"] != "2027-04-20" {
		t.Fatalf("preview: %s", pv.raw)
	}
	payID := pay["id"].(string)
	for range 2 {
		if r := adm.json("POST", adminRoot+"/payments/"+payID+"/cancel", nil); r.status != 200 || field(r, "client", "due_date") != "2026-12-20" {
			t.Fatalf("cancelar: %d %s", r.status, r.raw)
		}
	}
	if r := adm.json("PATCH", adminRoot+"/clients/"+id, map[string]any{"city": "Santos", "due_date": "2027-01-05"}); field(r, "client", "city") != "Santos" || field(r, "client", "due_date") != "2027-01-05" {
		t.Fatalf("patch: %s", r.raw)
	}

	// Id de administrador não é alcançável.
	for _, rt := range adminRoutes(e.userID("b@example.com"), uuid.NewString())[3:10] {
		var payload any
		if rt[0] == "PATCH" {
			payload = map[string]any{"name": "x"}
		} else if rt[0] == "POST" && rt[1][len(rt[1])-len("payments"):] == "payments" {
			payload = map[string]any{"id": uuid.NewString(), "months": 1, "amount_cents": 1}
		}
		if r := adm.json(rt[0], rt[1], payload); r.status != 404 {
			t.Errorf("admin alheio %s %s: %d %s", rt[0], rt[1], r.status, r.raw)
		}
	}

	// Senha nova derruba a sessão do cliente na hora, inclusive o refresh.
	cl := e.client()
	loginAs := func(c *client, pw string) resp {
		return c.json("POST", "/api/v1/auth/login", map[string]string{"email": "11 99999-8888", "password": pw})
	}
	if r := loginAs(cl, password); r.status != 200 {
		t.Fatalf("login do cliente: %d %s", r.status, r.raw)
	}
	if r := adm.json("POST", adminRoot+"/clients/"+id+"/block", nil); field(r, "client", "reason") != "manual" {
		t.Fatalf("bloquear: %s", r.raw)
	}
	if r := cl.write("POST", "/api/v1/sales"); r.errCode() != "account_blocked" {
		t.Fatalf("escrita bloqueada: %s", r.raw)
	}
	next := adm.json("POST", adminRoot+"/clients/"+id+"/password", nil)
	if next.status != 200 || next.body["password"] == password {
		t.Fatalf("senha nova: %d", next.status)
	}
	if r := cl.do("GET", "/api/v1/auth/me", nil, ""); r.status != 401 {
		t.Fatalf("access sobreviveu: %d", r.status)
	}
	if r := cl.json("POST", "/api/v1/auth/refresh", nil); r.status != 401 {
		t.Fatalf("refresh sobreviveu: %d %s", r.status, r.raw)
	}
	if r := loginAs(e.client(), next.body["password"].(string)); r.status != 200 {
		t.Fatalf("senha nova não entra: %d", r.status)
	}
}
