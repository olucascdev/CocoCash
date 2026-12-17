package httpapi

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

// TestIsolationBetweenClients: nada de um cliente é visível ou alterável por outro.
// Rotas de fiado entram aqui quando existirem (B4).
func TestIsolationBetweenClients(t *testing.T) {
	e := newEnv(t)
	a, b := e.client(), e.client()
	a.login("a@example.com")
	b.login("b@example.com")

	soldAt := "2026-12-14T17:00:00Z"
	manualOp, reviewOp := uuid.NewString(), uuid.NewString()
	manual := map[string]any{"operation_id": manualOp, "sold_at": soldAt, "amount_cents": 4321}
	r := a.json("POST", "/api/v1/sales", manual)
	if r.status != 201 {
		t.Fatalf("venda: %d %s", r.status, r.raw)
	}
	saleID := sale(r)["id"].(string)
	e.tr.set("não entendi nada", nil)
	if r := a.voice(reviewOp, soldAt); r.status != 201 || r.body["status"] != "needs_review" {
		t.Fatalf("revisão: %d %s", r.status, r.raw)
	}

	for _, rt := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/api/v1/sales/" + saleID, nil},
		{"PATCH", "/api/v1/sales/" + saleID, map[string]any{"amount_cents": 1}},
		{"POST", "/api/v1/sales/" + saleID + "/cancel", nil},
		{"GET", "/api/v1/sales/manual/" + manualOp, nil},
		{"GET", "/api/v1/voice/" + reviewOp, nil},
		{"POST", "/api/v1/voice/" + reviewOp + "/resolve", map[string]any{"amount_cents": 100}},
		{"POST", "/api/v1/voice/" + reviewOp + "/discard", nil},
	} {
		if r := b.json(rt.method, rt.path, rt.body); r.status != 404 {
			t.Errorf("%s %s: %d %s", rt.method, rt.path, r.status, r.raw)
		}
	}
	// O mesmo operation_id na voz não revela a gravação alheia.
	if r := b.voice(reviewOp, soldAt); r.errCode() != "operation_conflict" || strings.Contains(r.raw, "entendi") {
		t.Errorf("voz com UUID alheio: %d %s", r.status, r.raw)
	}
	for _, path := range []string{"/api/v1/sales", "/api/v1/voice/reviews",
		"/api/v1/reports?period=day&date=2026-12-14", "/api/v1/reports/summary"} {
		r := b.do("GET", path, nil, "")
		if r.status != 200 || strings.Contains(r.raw, saleID) || strings.Contains(r.raw, reviewOp) || strings.Contains(r.raw, "4321") {
			t.Errorf("GET %s: %d %s", path, r.status, r.raw)
		}
	}
	// O mesmo operation_id em outra conta é outra venda.
	if r := b.json("POST", "/api/v1/sales", manual); r.status != 201 || sale(r)["id"] == saleID {
		t.Errorf("UUID manual alheio: %d %s", r.status, r.raw)
	}
	got := a.do("GET", "/api/v1/sales/"+saleID, nil, "")
	if num(sale(got)["amount_cents"]) != 4321 || sale(got)["status"] != "completed" {
		t.Errorf("venda de A foi alterada: %s", got.raw)
	}
	if r := a.do("GET", "/api/v1/voice/"+reviewOp, nil, ""); r.body["status"] != "needs_review" {
		t.Errorf("revisão de A foi alterada: %s", r.raw)
	}
}
