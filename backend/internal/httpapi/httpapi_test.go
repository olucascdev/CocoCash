package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/textproto"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/config"
	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/sales"
	"github.com/cococash/backend/internal/transcription"
	"github.com/cococash/backend/internal/voice"
	"github.com/cococash/backend/migrations"
)

func init() { gin.SetMode(gin.ReleaseMode) }

const testOrigin = "http://localhost:3000"

// fakeTranscriber devolve o texto/erro configurado e conta chamadas.
type fakeTranscriber struct {
	mu    sync.Mutex
	text  string
	err   error
	delay time.Duration
	calls atomic.Int64
}

func (f *fakeTranscriber) set(text string, err error) {
	f.mu.Lock()
	f.text, f.err = text, err
	f.mu.Unlock()
}

func (f *fakeTranscriber) Transcribe(ctx context.Context, wav []byte) (string, error) {
	f.calls.Add(1)
	f.mu.Lock()
	text, err, delay := f.text, f.err, f.delay
	f.mu.Unlock()
	if delay > 0 {
		time.Sleep(delay)
	}
	return text, err
}

type busyLimiter struct{}

func (busyLimiter) Acquire(context.Context) (func(), error) { return nil, transcription.ErrBusy }

type clock struct{ t atomic.Value }

func (c *clock) now() time.Time  { return c.t.Load().(time.Time) }
func (c *clock) set(t time.Time) { c.t.Store(t) }

type env struct {
	t     *testing.T
	srv   *httptest.Server
	deps  *Deps
	tr    *fakeTranscriber
	clock *clock
}

func newEnv(t *testing.T) *env {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "api.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	ctx := context.Background()
	if err := database.Migrate(ctx, db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	loc, _ := time.LoadLocation("America/Sao_Paulo")
	cfg := &config.Config{
		Env: "test", Origin: testOrigin, Timezone: loc, JWTSecret: []byte(strings.Repeat("s", 32)),
		AccessTTL: 15 * time.Minute, RefreshTTL: 720 * time.Hour, CookieSecure: false,
		MaxAudioBytes: 64 << 10, MaxAudioDuration: 15 * time.Second, MaxSaleCents: 1_000_000,
		SoldAtFutureTolerance: 10 * time.Minute, SoldAtMaxAge: 2160 * time.Hour,
	}
	clk := &clock{}
	clk.set(time.Date(2026, 12, 14, 18, 0, 0, 0, time.UTC))
	ss := &sales.Service{DB: db, MaxCents: cfg.MaxSaleCents, Now: clk.now}
	tr := &fakeTranscriber{text: "quinze reais"}
	d := &Deps{
		Config: cfg, DB: db,
		Tokens:       auth.TokenIssuer{Secret: cfg.JWTSecret, TTL: cfg.AccessTTL},
		Sessions:     auth.Sessions{DB: db, TTL: cfg.RefreshTTL},
		LoginLimiter: auth.NewLoginLimiter(15*time.Minute, 5, 30),
		Sales:        ss,
		Voice:        &voice.Service{DB: db, Sales: ss, Parser: voice.Parser{MaxCents: cfg.MaxSaleCents}, Now: clk.now},
		Transcriber:  tr,
		Limiter:      transcription.NewLimiter(4, time.Second),
		Now:          clk.now,
	}
	for _, e := range []string{"a@example.com", "b@example.com"} {
		if _, err := auth.CreateUser(ctx, db, e, "Vendedor", "senha-forte-123", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	r, err := NewRouter(*d)
	if err != nil {
		t.Fatal(err)
	}
	r.GET("/panic", func(*gin.Context) { panic("boom /secret/path") })
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, deps: d, tr: tr, clock: clk}
}

// rebuild recria o roteador com deps alteradas (mesmo banco).
func (e *env) rebuild(mut func(d *Deps)) {
	d := *e.deps
	mut(&d)
	r, err := NewRouter(d)
	if err != nil {
		e.t.Fatal(err)
	}
	e.srv.Config.Handler = r
}

type client struct {
	e   *env
	hc  *http.Client
	csr bool // envia X-CSRF-Token
}

func (e *env) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{e: e, hc: &http.Client{Jar: jar}, csr: true}
}

func (c *client) cookie(name string) string {
	u, _ := url.Parse(c.e.srv.URL + "/api/v1/auth/")
	for _, ck := range c.hc.Jar.Cookies(u) {
		if ck.Name == name {
			return ck.Value
		}
	}
	return ""
}

type resp struct {
	status int
	header http.Header
	body   map[string]any
	raw    string
}

func (r resp) errCode() string {
	if e, ok := r.body["error"].(map[string]any); ok {
		return e["code"].(string)
	}
	return ""
}

func (c *client) do(method, path string, body io.Reader, contentType string) resp {
	c.e.t.Helper()
	req, _ := http.NewRequest(method, c.e.srv.URL+path, body)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if method != http.MethodGet {
		req.Header.Set("Origin", testOrigin)
		if c.csr {
			req.Header.Set("X-CSRF-Token", c.cookie("cc_csrf"))
		}
	}
	res, err := c.hc.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, header: res.Header, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

func (c *client) json(method, path string, v any) resp {
	var body io.Reader
	if v != nil {
		b, _ := json.Marshal(v)
		body = bytes.NewReader(b)
	}
	return c.do(method, path, body, "application/json")
}

func (c *client) login(email string) {
	c.e.t.Helper()
	r := c.json("POST", "/api/v1/auth/login", map[string]string{"email": email, "password": "senha-forte-123"})
	if r.status != 200 {
		c.e.t.Fatalf("login %d %s", r.status, r.raw)
	}
}

func voiceBody(opID, soldAt string, audio []byte, mimeType string) (io.Reader, string) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if opID != "" {
		w.WriteField("operation_id", opID)
	}
	if soldAt != "" {
		w.WriteField("sold_at", soldAt)
	}
	if audio != nil {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", `form-data; name="audio"; filename="a.webm"`)
		h.Set("Content-Type", mimeType)
		p, _ := w.CreatePart(h)
		p.Write(audio)
	}
	w.Close()
	return &buf, w.FormDataContentType()
}

func (c *client) voice(opID, soldAt string) resp {
	body, ct := voiceBody(opID, soldAt, []byte("fake-audio-bytes"), "audio/webm;codecs=opus")
	return c.do("POST", "/api/v1/voice", body, ct)
}

func sale(r resp) map[string]any {
	if s, ok := r.body["sale"].(map[string]any); ok {
		return s
	}
	return nil
}

func num(v any) int64 { return int64(v.(float64)) }

func (e *env) countSales() int {
	var n int
	e.deps.DB.QueryRow(`SELECT COUNT(*) FROM sales`).Scan(&n)
	return n
}

func (e *env) countOps() int {
	var n int
	e.deps.DB.QueryRow(`SELECT COUNT(*) FROM voice_operations`).Scan(&n)
	return n
}

// ---------------------------------------------------------------------------

func TestHealthAndErrorsEnvelope(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	r := c.do("GET", "/healthz", nil, "")
	if r.status != 200 || r.body["status"] != "ok" {
		t.Fatalf("healthz %d %s", r.status, r.raw)
	}
	r = c.do("GET", "/nada", nil, "")
	if r.status != 404 || r.errCode() != "not_found" {
		t.Fatalf("404 %s", r.raw)
	}
	r = c.do("GET", "/panic", nil, "")
	if r.status != 500 || r.errCode() != "internal_error" || strings.Contains(r.raw, "boom") || strings.Contains(r.raw, "goroutine") {
		t.Fatalf("panic %d %s", r.status, r.raw)
	}
	if e := r.body["error"].(map[string]any); e["retryable"] != true || e["message"] == "" {
		t.Fatal("envelope incompleto")
	}
	r = c.do("DELETE", "/api/v1/auth/me", nil, "")
	if r.status != 405 || r.errCode() != "method_not_allowed" {
		t.Fatalf("405 %d %s", r.status, r.raw)
	}
}

func TestAuthFlow(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	if r := c.json("GET", "/api/v1/auth/me", nil); r.status != 401 || r.errCode() != "unauthenticated" {
		t.Fatalf("me sem sessão %d", r.status)
	}
	if r := c.json("POST", "/api/v1/auth/login", map[string]string{"email": "a@example.com", "password": "errada-errada"}); r.status != 401 || r.errCode() != "invalid_credentials" {
		t.Fatalf("senha errada %d %s", r.status, r.raw)
	}
	if r := c.json("POST", "/api/v1/auth/login", map[string]string{"email": "zz@example.com", "password": "errada-errada"}); r.errCode() != "invalid_credentials" {
		t.Fatal("inexistente deve ter mesma resposta")
	}
	// login sem Origin
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/auth/login", strings.NewReader(`{"email":"a@example.com","password":"senha-forte-123"}`))
	res, _ := http.DefaultClient.Do(req)
	if res.StatusCode != 403 {
		t.Fatalf("login sem Origin %d", res.StatusCode)
	}
	res.Body.Close()

	req, _ = http.NewRequest("POST", e.srv.URL+"/api/v1/auth/login", strings.NewReader(`{"email":"a@example.com","password":"senha-forte-123"}`))
	req.Header.Set("Origin", testOrigin)
	res, _ = http.DefaultClient.Do(req)
	cookies := map[string]*http.Cookie{}
	for _, ck := range res.Cookies() {
		cookies[ck.Name] = ck
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("login %d", res.StatusCode)
	}
	if a := cookies["cc_access"]; a == nil || !a.HttpOnly || a.Path != "/api" || a.SameSite != http.SameSiteStrictMode {
		t.Fatalf("cc_access %+v", a)
	}
	if rf := cookies["cc_refresh"]; rf == nil || !rf.HttpOnly || rf.Path != "/api/v1/auth" {
		t.Fatalf("cc_refresh %+v", rf)
	}
	if cs := cookies["cc_csrf"]; cs == nil || cs.HttpOnly || cs.Path != "/" {
		t.Fatalf("cc_csrf %+v", cs)
	}

	c.login("A@Example.com")
	r := c.json("GET", "/api/v1/auth/me", nil)
	if r.status != 200 || r.body["user"].(map[string]any)["email"] != "a@example.com" {
		t.Fatalf("me %d %s", r.status, r.raw)
	}
	oldRefresh := c.cookie("cc_refresh")
	// refresh sem CSRF → 403
	c.csr = false
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 403 || r.errCode() != "csrf_failed" {
		t.Fatalf("refresh sem csrf %d", r.status)
	}
	c.csr = true
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 200 {
		t.Fatalf("refresh %d %s", r.status, r.raw)
	}
	if c.cookie("cc_refresh") == oldRefresh {
		t.Fatal("refresh não rotacionou")
	}
	// token antigo não serve mais
	stale := e.client()
	stale.hc.Jar.SetCookies(mustURL(e.srv.URL+"/api/v1/auth/"), []*http.Cookie{
		{Name: "cc_refresh", Value: oldRefresh, Path: "/api/v1/auth"}, {Name: "cc_csrf", Value: "x", Path: "/"}})
	// dentro da janela de graça: 409 refresh_superseded (sem nova sessão)
	if r := stale.json("POST", "/api/v1/auth/refresh", nil); r.status != 409 || r.errCode() != "refresh_superseded" || stale.cookie("cc_access") != "" {
		t.Fatalf("refresh antigo %d %s", r.status, r.raw)
	}
	// logout revoga
	refreshBefore := c.cookie("cc_refresh")
	if r := c.json("POST", "/api/v1/auth/logout", nil); r.status != 204 {
		t.Fatalf("logout %d", r.status)
	}
	if c.cookie("cc_access") != "" || c.cookie("cc_refresh") != "" {
		t.Fatal("cookies não apagados")
	}
	if _, _, err := e.deps.Sessions.Rotate(context.Background(), refreshBefore, time.Now()); err == nil {
		t.Fatal("sessão não revogada no logout")
	}
	if r := c.json("GET", "/api/v1/auth/me", nil); r.status != 401 {
		t.Fatal("me após logout")
	}
	// access expirado → 401
	c.login("a@example.com")
	e.clock.set(e.clock.now().Add(16 * time.Minute))
	if r := c.json("GET", "/api/v1/sales", nil); r.status != 401 {
		t.Fatalf("access expirado %d", r.status)
	}
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 200 {
		t.Fatalf("refresh após expirar %d", r.status)
	}
	if r := c.json("GET", "/api/v1/sales", nil); r.status != 200 {
		t.Fatalf("após refresh %d", r.status)
	}
}

func mustURL(s string) *url.URL { u, _ := url.Parse(s); return u }

func TestLoginRateLimit(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	for i := 0; i < 5; i++ {
		c.json("POST", "/api/v1/auth/login", map[string]string{"email": "a@example.com", "password": "errada-errada"})
	}
	r := c.json("POST", "/api/v1/auth/login", map[string]string{"email": "a@example.com", "password": "senha-forte-123"})
	if r.status != 429 || r.errCode() != "too_many_attempts" || r.header.Get("Retry-After") == "" {
		t.Fatalf("rate limit %d %s", r.status, r.raw)
	}
}

func TestCSRF(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	op := uuid.NewString()
	r := c.voice(op, "2026-12-14T14:59:00-03:00")
	id := sale(r)["id"].(string)
	c.csr = false
	if r := c.json("PATCH", "/api/v1/sales/"+id, map[string]int{"amount_cents": 1}); r.status != 403 || r.errCode() != "csrf_failed" {
		t.Fatalf("sem token %d", r.status)
	}
	c.csr = true
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/sales/"+id+"/cancel", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("X-CSRF-Token", c.cookie("cc_csrf"))
	res, _ := c.hc.Do(req)
	res.Body.Close()
	if res.StatusCode != 403 {
		t.Fatalf("origem errada %d", res.StatusCode)
	}
	if s, _ := e.deps.Sales.Get(context.Background(), userIDOf(t, e, "a@example.com"), id); s.Status != "completed" {
		t.Fatal("mutação passou sem CSRF")
	}
}

func userIDOf(t *testing.T, e *env, email string) string {
	var id string
	if err := e.deps.DB.QueryRow(`SELECT id FROM users WHERE email = ?`, email).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestVoiceFlowEditCancelResend(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	op := uuid.NewString()
	soldAt := "2026-12-14T14:50:00-03:00"
	r := c.voice(op, soldAt)
	if r.status != 201 || r.body["status"] != "accepted" || r.body["operation_id"] != op || num(sale(r)["amount_cents"]) != 1500 {
		t.Fatalf("voz %d %s", r.status, r.raw)
	}
	if sale(r)["sold_at"] != "2026-12-14T17:50:00.000Z" || r.body["transcription"] != "quinze reais" {
		t.Fatalf("sold_at/transcrição: %s", r.raw)
	}
	saleID := sale(r)["id"].(string)

	// resposta perdida: consulta e reenvio devolvem o existente, sem transcrever de novo
	calls := e.tr.calls.Load()
	if g := c.json("GET", "/api/v1/voice/"+op, nil); g.status != 200 || sale(g)["id"] != saleID {
		t.Fatalf("get op %d", g.status)
	}
	if r2 := c.voice(op, soldAt); r2.status != 200 || sale(r2)["id"] != saleID {
		t.Fatalf("reenvio %d %s", r2.status, r2.raw)
	}
	if e.tr.calls.Load() != calls {
		t.Fatal("reenvio reprocessou o áudio")
	}

	// editar e reenviar: mantém edição
	p := c.json("PATCH", "/api/v1/sales/"+saleID, map[string]int{"amount_cents": 1000})
	if p.status != 200 || num(sale(p)["amount_cents"]) != 1000 || sale(p)["transcription"] != "quinze reais" || sale(p)["sold_at"] != "2026-12-14T17:50:00.000Z" {
		t.Fatalf("patch %d %s", p.status, p.raw)
	}
	if r3 := c.voice(op, soldAt); num(sale(r3)["amount_cents"]) != 1000 {
		t.Fatal("reenvio reverteu edição")
	}
	// cancelar e reenviar: mantém cancelamento
	if x := c.json("POST", "/api/v1/sales/"+saleID+"/cancel", nil); x.status != 200 || sale(x)["status"] != "canceled" {
		t.Fatalf("cancel %d", x.status)
	}
	if x := c.json("POST", "/api/v1/sales/"+saleID+"/cancel", nil); x.status != 200 {
		t.Fatal("cancel idempotente")
	}
	if r4 := c.voice(op, soldAt); sale(r4)["status"] != "canceled" {
		t.Fatal("reenvio reverteu cancelamento")
	}
	if x := c.json("PATCH", "/api/v1/sales/"+saleID, map[string]int{"amount_cents": 700}); x.status != 409 || x.errCode() != "sale_canceled" {
		t.Fatalf("patch cancelada %d", x.status)
	}
	if e.countSales() != 1 {
		t.Fatalf("vendas=%d", e.countSales())
	}
}

func TestConcurrentVoiceResend(t *testing.T) {
	e := newEnv(t)
	e.tr.delay = 20 * time.Millisecond
	c := e.client()
	c.login("a@example.com")
	op := uuid.NewString()
	var wg sync.WaitGroup
	var created, ok, busy atomic.Int64
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := c.voice(op, "2026-12-14T14:59:00-03:00")
			switch r.status {
			case 201:
				created.Add(1)
			case 200:
				ok.Add(1)
			case 503:
				if r.errCode() != "server_busy" {
					t.Errorf("unexpected 503: %s", r.raw)
				}
				busy.Add(1)
			default:
				t.Errorf("status %d %s", r.status, r.raw)
			}
		}()
	}
	wg.Wait()
	if created.Load() != 1 || ok.Load()+busy.Load() != 7 || e.countSales() != 1 || e.countOps() != 1 {
		t.Fatalf("created=%d ok=%d busy=%d sales=%d ops=%d", created.Load(), ok.Load(), busy.Load(), e.countSales(), e.countOps())
	}
	if r := c.voice(op, "2026-12-14T14:59:00-03:00"); r.status != 200 {
		t.Fatalf("retry after busy: %d %s", r.status, r.raw)
	}
}

func TestReviewResolveTwiceAndDiscard(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	e.tr.set("vendi um litro", nil)
	op := uuid.NewString()
	r := c.voice(op, "2026-12-14T14:00:00-03:00")
	if r.status != 201 || r.body["status"] != "needs_review" || r.body["reason"] != "amount_missing" || r.body["sale"] != nil {
		t.Fatalf("review %d %s", r.status, r.raw)
	}
	if e.countSales() != 0 {
		t.Fatal("revisão criou venda")
	}
	l := c.json("GET", "/api/v1/voice/reviews", nil)
	if items := l.body["items"].([]any); len(items) != 1 {
		t.Fatalf("reviews %s", l.raw)
	}
	if s := c.json("GET", "/api/v1/reports/summary", nil); num(s.body["pending_reviews_count"]) != 1 || num(s.body["day"].(map[string]any)["total_cents"]) != 0 {
		t.Fatalf("summary com pendência: %s", s.raw)
	}
	if x := c.json("POST", "/api/v1/voice/"+op+"/resolve", map[string]any{"amount_cents": 15.5}); x.status != 400 {
		t.Fatalf("float aceito %d", x.status)
	}
	if x := c.json("POST", "/api/v1/voice/"+op+"/resolve", map[string]any{"amount_cents": 0}); x.status != 422 || x.errCode() != "invalid_amount" {
		t.Fatalf("zero aceito %d", x.status)
	}
	r1 := c.json("POST", "/api/v1/voice/"+op+"/resolve", map[string]int{"amount_cents": 1500})
	r2 := c.json("POST", "/api/v1/voice/"+op+"/resolve", map[string]int{"amount_cents": 2000})
	if r1.status != 201 || r2.status != 200 || sale(r1)["id"] != sale(r2)["id"] || num(sale(r2)["amount_cents"]) != 1500 {
		t.Fatalf("resolve 2x: %d %d %s", r1.status, r2.status, r2.raw)
	}
	if sale(r1)["sold_at"] != "2026-12-14T17:00:00.000Z" {
		t.Fatal("resolução deve usar sold_at da gravação")
	}
	if e.countSales() != 1 {
		t.Fatal("resolver 2x duplicou")
	}
	if x := c.json("POST", "/api/v1/voice/"+op+"/discard", nil); x.status != 409 || x.errCode() != "operation_already_accepted" {
		t.Fatalf("discard aceito %d", x.status)
	}
	// descarte idempotente; reenvio após descarte não cria venda
	e.tr.set("dez ou quinze reais", nil)
	op2 := uuid.NewString()
	c.voice(op2, "2026-12-14T14:00:00-03:00")
	for i := 0; i < 2; i++ {
		if x := c.json("POST", "/api/v1/voice/"+op2+"/discard", nil); x.status != 200 || x.body["status"] != "discarded" {
			t.Fatalf("discard %d %s", x.status, x.raw)
		}
	}
	e.tr.set("quinze reais", nil)
	if x := c.voice(op2, "2026-12-14T14:00:00-03:00"); x.status != 200 || x.body["status"] != "discarded" || x.body["sale"] != nil {
		t.Fatalf("reenvio de descartada %d %s", x.status, x.raw)
	}
	if x := c.json("POST", "/api/v1/voice/"+op2+"/resolve", map[string]int{"amount_cents": 100}); x.status != 409 || x.errCode() != "operation_discarded" {
		t.Fatalf("resolve descartada %d", x.status)
	}
	if e.countSales() != 1 {
		t.Fatal("venda extra")
	}
}

func TestTranscriptionFailures(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	soldAt := "2026-12-14T14:00:00-03:00"

	// sem fala → revisão no_speech (não é erro)
	e.tr.set("", transcription.ErrNoSpeech)
	r := c.voice(uuid.NewString(), soldAt)
	if r.status != 201 || r.body["status"] != "needs_review" || r.body["reason"] != "no_speech" || r.body["transcription"] != nil {
		t.Fatalf("no speech %d %s", r.status, r.raw)
	}

	cases := []struct {
		err    error
		status int
		code   string
		retry  bool
	}{
		{transcription.ErrUnavailable, 503, "transcription_unavailable", true},
		{transcription.ErrInvalidResponse, 503, "transcription_unavailable", true},
		{transcription.ErrTimeout, 504, "transcription_timeout", true},
		{fmt.Errorf("wrap: %w", context.DeadlineExceeded), 504, "transcription_timeout", true},
		{transcription.ErrInvalidAudio, 422, "audio_invalid", false},
		{transcription.ErrEmptyAudio, 422, "audio_empty", false},
		{transcription.ErrAudioTooLong, 422, "audio_too_long", false},
	}
	before := e.countOps()
	for _, tc := range cases {
		e.tr.set("", tc.err)
		op := uuid.NewString()
		r := c.voice(op, soldAt)
		if r.status != tc.status || r.errCode() != tc.code || r.body["error"].(map[string]any)["retryable"] != tc.retry {
			t.Errorf("%v: %d %s", tc.err, r.status, r.raw)
		}
		if tc.status == 503 && r.header.Get("Retry-After") == "" {
			t.Errorf("%v: sem Retry-After", tc.err)
		}
	}
	if e.countOps() != before || e.countSales() != 0 {
		t.Fatal("falha de transcrição persistiu operação/venda")
	}
	// depois que o Whisper volta, o mesmo UUID é processado normalmente
	e.tr.set("", transcription.ErrUnavailable)
	op := uuid.NewString()
	c.voice(op, soldAt)
	e.tr.set("quinze reais", nil)
	if r := c.voice(op, soldAt); r.status != 201 || r.body["status"] != "accepted" {
		t.Fatalf("retry após falha %d %s", r.status, r.raw)
	}

	// sobrecarga
	e.rebuild(func(d *Deps) { d.Limiter = busyLimiter{} })
	r = c.voice(uuid.NewString(), soldAt)
	if r.status != 503 || r.errCode() != "server_busy" || r.header.Get("Retry-After") == "" {
		t.Fatalf("busy %d %s", r.status, r.raw)
	}
}

func TestVoiceValidation(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	ok := "2026-12-14T14:00:00-03:00"
	check := func(name string, r resp, status int, code string) {
		t.Helper()
		if r.status != status || r.errCode() != code {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}
	check("uuid", c.voice("nao-uuid", ok), 400, "invalid_operation_id")
	check("sold_at ausente", c.voice(uuid.NewString(), ""), 422, "invalid_sold_at")
	check("sold_at sem offset", c.voice(uuid.NewString(), "2026-12-14T14:00:00"), 422, "invalid_sold_at")
	check("sold_at futuro", c.voice(uuid.NewString(), "2026-12-14T15:30:00-03:00"), 422, "invalid_sold_at")
	check("sold_at antigo", c.voice(uuid.NewString(), "2026-01-01T10:00:00-03:00"), 422, "invalid_sold_at")
	b, ct := voiceBody(uuid.NewString(), ok, nil, "")
	check("sem áudio", c.do("POST", "/api/v1/voice", b, ct), 400, "audio_missing")
	b, ct = voiceBody(uuid.NewString(), ok, []byte{}, "audio/webm")
	check("vazio", c.do("POST", "/api/v1/voice", b, ct), 422, "audio_empty")
	b, ct = voiceBody(uuid.NewString(), ok, []byte("x"), "text/plain")
	check("mime", c.do("POST", "/api/v1/voice", b, ct), 415, "unsupported_media_type")
	b, ct = voiceBody(uuid.NewString(), ok, bytes.Repeat([]byte("a"), 65<<10), "audio/webm")
	check("grande", c.do("POST", "/api/v1/voice", b, ct), 413, "audio_too_large")
	check("não multipart", c.json("POST", "/api/v1/voice", map[string]string{"a": "b"}), 415, "unsupported_media_type")
	if e.countOps() != 0 {
		t.Fatal("validação falha persistiu operação")
	}
	// não autenticado
	anon := e.client()
	if r := anon.voice(uuid.NewString(), ok); r.status != 401 && r.status != 403 {
		t.Fatalf("anônimo %d", r.status)
	}
}

func TestUserIsolation(t *testing.T) {
	e := newEnv(t)
	a, b := e.client(), e.client()
	a.login("a@example.com")
	b.login("b@example.com")
	opA := uuid.NewString()
	r := a.voice(opA, "2026-12-14T14:00:00-03:00")
	saleA := sale(r)["id"].(string)
	e.tr.set("vendi um litro", nil)
	reviewA := uuid.NewString()
	a.voice(reviewA, "2026-12-14T14:01:00-03:00")
	e.tr.set("quinze reais", nil)

	check := func(name string, r resp, status int, code string) {
		t.Helper()
		if r.status != status || r.errCode() != code {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
		if strings.Contains(r.raw, saleA) || strings.Contains(r.raw, "quinze") || strings.Contains(r.raw, "litro") {
			t.Errorf("%s: vazou dados: %s", name, r.raw)
		}
	}
	check("get sale", b.json("GET", "/api/v1/sales/"+saleA, nil), 404, "not_found")
	check("patch sale", b.json("PATCH", "/api/v1/sales/"+saleA, map[string]int{"amount_cents": 1}), 404, "not_found")
	check("cancel sale", b.json("POST", "/api/v1/sales/"+saleA+"/cancel", nil), 404, "not_found")
	check("get op", b.json("GET", "/api/v1/voice/"+opA, nil), 404, "not_found")
	check("post op alheio", b.voice(opA, "2026-12-14T14:00:00-03:00"), 409, "operation_conflict")
	check("resolve alheio", b.json("POST", "/api/v1/voice/"+reviewA+"/resolve", map[string]int{"amount_cents": 1}), 404, "not_found")
	check("discard alheio", b.json("POST", "/api/v1/voice/"+reviewA+"/discard", nil), 404, "not_found")
	if l := b.json("GET", "/api/v1/sales", nil); len(l.body["items"].([]any)) != 0 {
		t.Fatal("lista de B tem vendas de A")
	}
	if l := b.json("GET", "/api/v1/voice/reviews", nil); len(l.body["items"].([]any)) != 0 {
		t.Fatal("revisões de A visíveis para B")
	}
	if s := b.json("GET", "/api/v1/reports/summary", nil); num(s.body["day"].(map[string]any)["total_cents"]) != 0 || num(s.body["pending_reviews_count"]) != 0 {
		t.Fatal("resumo de B inclui A")
	}
	// A continua intacto
	if g := a.json("GET", "/api/v1/sales/"+saleA, nil); g.status != 200 || num(sale(g)["amount_cents"]) != 1500 || sale(g)["status"] != "completed" {
		t.Fatal("venda de A alterada")
	}
	if e.countSales() != 1 {
		t.Fatal("conflito criou venda")
	}
}

func TestMidnightAttribution(t *testing.T) {
	e := newEnv(t)
	// Envio às 00:30 do dia 15 (local) de uma gravação feita às 23:50 do dia 14.
	e.clock.set(time.Date(2026, 12, 15, 3, 30, 0, 0, time.UTC))
	c := e.client()
	c.login("a@example.com")
	if r := c.voice(uuid.NewString(), "2026-12-14T23:50:00-03:00"); r.status != 201 {
		t.Fatalf("voz %d %s", r.status, r.raw)
	}
	d14 := c.json("GET", "/api/v1/reports?period=day&date=2026-12-14", nil)
	d15 := c.json("GET", "/api/v1/reports?period=day&date=2026-12-15", nil)
	if num(d14.body["total_cents"]) != 1500 || num(d15.body["total_cents"]) != 0 {
		t.Fatalf("dia 14=%v dia 15=%v", d14.body["total_cents"], d15.body["total_cents"])
	}
	series := d14.body["series"].([]any)
	if len(series) != 24 || num(series[23].(map[string]any)["total_cents"]) != 1500 || series[23].(map[string]any)["label"] != "23" {
		t.Fatalf("série: %v", series[23])
	}
	s := c.json("GET", "/api/v1/reports/summary", nil)
	if s.body["today"] != "2026-12-15" || num(s.body["day"].(map[string]any)["total_cents"]) != 0 ||
		num(s.body["week"].(map[string]any)["total_cents"]) != 1500 || num(s.body["month"].(map[string]any)["total_cents"]) != 1500 {
		t.Fatalf("summary %s", s.raw)
	}
	// listagem por data local
	l := c.json("GET", "/api/v1/sales?from=2026-12-14&to=2026-12-14", nil)
	if len(l.body["items"].([]any)) != 1 {
		t.Fatalf("filtro dia 14: %s", l.raw)
	}
	if l := c.json("GET", "/api/v1/sales?from=2026-12-15", nil); len(l.body["items"].([]any)) != 0 {
		t.Fatal("filtro dia 15")
	}
}

func TestReportsExample(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	var ids []string
	for i, txt := range []string{"quinze reais", "cinco reais", "trinta reais"} {
		e.tr.set(txt, nil)
		r := c.voice(uuid.NewString(), fmt.Sprintf("2026-12-14T1%d:00:00-03:00", i))
		ids = append(ids, sale(r)["id"].(string))
	}
	day := func() (int64, int64, int64) {
		r := c.json("GET", "/api/v1/reports?period=day&date=2026-12-14", nil)
		return num(r.body["total_cents"]), num(r.body["sales_count"]), num(r.body["average_ticket_cents"])
	}
	if tot, n, avg := day(); tot != 5000 || n != 3 || avg != 1667 {
		t.Fatalf("inicial %d %d %d", tot, n, avg)
	}
	c.json("PATCH", "/api/v1/sales/"+ids[0], map[string]int{"amount_cents": 1000})
	if tot, _, _ := day(); tot != 4500 {
		t.Fatalf("após edição %d", tot)
	}
	c.json("POST", "/api/v1/sales/"+ids[1]+"/cancel", nil)
	if tot, n, avg := day(); tot != 4000 || n != 2 || avg != 2000 {
		t.Fatalf("após cancelamento %d %d %d", tot, n, avg)
	}
	w := c.json("GET", "/api/v1/reports?period=week&date=2026-12-16", nil)
	if w.body["start_local"] != "2026-12-14" || w.body["end_local"] != "2026-12-21" || len(w.body["series"].([]any)) != 7 || num(w.body["total_cents"]) != 4000 {
		t.Fatalf("semana %s", w.raw)
	}
	m := c.json("GET", "/api/v1/reports?period=month&date=2026-12-01", nil)
	if len(m.body["series"].([]any)) != 31 || num(m.body["total_cents"]) != 4000 || m.body["start"] != "2026-12-01T03:00:00.000Z" {
		t.Fatalf("mês %s", m.raw)
	}
	empty := c.json("GET", "/api/v1/reports?period=month&date=2026-11-10", nil)
	if empty.status != 200 || num(empty.body["total_cents"]) != 0 || num(empty.body["average_ticket_cents"]) != 0 || num(empty.body["sales_count"]) != 0 {
		t.Fatalf("vazio %s", empty.raw)
	}
	if r := c.json("GET", "/api/v1/reports?period=year", nil); r.status != 400 || r.errCode() != "invalid_period" {
		t.Fatal("período inválido")
	}
	if r := c.json("GET", "/api/v1/reports?period=day&date=2026-02-30", nil); r.status != 400 || r.errCode() != "invalid_date" {
		t.Fatal("data inválida")
	}
	s := c.json("GET", "/api/v1/reports/summary", nil)
	if num(s.body["day"].(map[string]any)["total_cents"]) != 4000 || len(s.body["recent_sales"].([]any)) != 3 {
		t.Fatalf("summary %s", s.raw)
	}
}

func TestSalesListHTTP(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	for i := 0; i < 5; i++ {
		c.voice(uuid.NewString(), fmt.Sprintf("2026-12-14T1%d:00:00-03:00", i))
	}
	seen := 0
	cursor := ""
	for {
		path := "/api/v1/sales?limit=2"
		if cursor != "" {
			path += "&cursor=" + url.QueryEscape(cursor)
		}
		r := c.json("GET", path, nil)
		if r.status != 200 {
			t.Fatalf("%d %s", r.status, r.raw)
		}
		seen += len(r.body["items"].([]any))
		if r.body["next_cursor"] == nil {
			break
		}
		cursor = r.body["next_cursor"].(string)
	}
	if seen != 5 {
		t.Fatalf("seen=%d", seen)
	}
	for _, q := range []string{"limit=0", "limit=abc", "status=x", "from=14/12/2026", "cursor=%40%40", "from=2026-12-15&to=2026-12-14"} {
		if r := c.json("GET", "/api/v1/sales?"+q, nil); r.status != 400 {
			t.Errorf("%s: %d", q, r.status)
		}
	}
	if r := c.json("GET", "/api/v1/sales?status=canceled", nil); len(r.body["items"].([]any)) != 0 {
		t.Fatal("filtro status")
	}
	if r := c.json("GET", "/api/v1/sales/"+uuid.NewString(), nil); r.status != 404 {
		t.Fatal("404")
	}
	big := strings.Repeat("a", 20<<10)
	if r := c.do("PATCH", "/api/v1/sales/"+uuid.NewString(), strings.NewReader(`{"amount_cents":1,"x":"`+big+`"}`), "application/json"); r.status != 413 {
		t.Fatalf("corpo grande %d", r.status)
	}
	if r := c.json("PATCH", "/api/v1/sales/"+uuid.NewString(), map[string]any{"amount_cents": 1, "extra": 1}); r.status != 400 {
		t.Fatalf("campo extra %d", r.status)
	}
}

func TestConcurrentRefreshKeepsSession(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	c.login("a@example.com")
	refresh, csrf := c.cookie("cc_refresh"), c.cookie("cc_csrf")
	post := func() *http.Response {
		req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/auth/refresh", nil)
		req.Header.Set("Origin", testOrigin)
		req.Header.Set("X-CSRF-Token", csrf)
		req.AddCookie(&http.Cookie{Name: "cc_refresh", Value: refresh})
		req.AddCookie(&http.Cookie{Name: "cc_csrf", Value: csrf})
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		return res
	}
	first := post()
	if first.StatusCode != 200 {
		t.Fatalf("primeiro refresh %d", first.StatusCode)
	}
	// Aplica os cookies novos da primeira resposta (como o navegador faria).
	c.hc.Jar.SetCookies(mustURL(e.srv.URL+"/api/v1/auth/"), first.Cookies())
	c.hc.Jar.SetCookies(mustURL(e.srv.URL+"/api/"), first.Cookies())

	e.clock.set(e.clock.now().Add(2 * time.Second))
	second := post()
	if second.StatusCode != 409 {
		t.Fatalf("segundo refresh %d", second.StatusCode)
	}
	if len(second.Header.Values("Set-Cookie")) != 0 {
		t.Fatalf("segundo refresh não pode mexer nos cookies: %v", second.Header.Values("Set-Cookie"))
	}
	if r := c.json("GET", "/api/v1/auth/me", nil); r.status != 200 {
		t.Fatalf("sessão do primeiro refresh perdida: %d", r.status)
	}
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 200 {
		t.Fatalf("refresh novo deveria seguir válido: %d %s", r.status, r.raw)
	}
	// Corpo/código do segundo
	e.clock.set(e.clock.now().Add(time.Second))
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/auth/refresh", nil)
	req.Header.Set("Origin", testOrigin)
	req.Header.Set("X-CSRF-Token", csrf)
	req.AddCookie(&http.Cookie{Name: "cc_refresh", Value: refresh})
	req.AddCookie(&http.Cookie{Name: "cc_csrf", Value: csrf})
	res, _ := http.DefaultClient.Do(req)
	var body map[string]map[string]any
	json.NewDecoder(res.Body).Decode(&body)
	res.Body.Close()
	if body["error"]["code"] != "refresh_superseded" || body["error"]["retryable"] != true {
		t.Fatalf("envelope %v", body)
	}
	// Fora da janela de graça: reuso suspeito → 401 e limpeza de cookies.
	e.clock.set(e.clock.now().Add(time.Minute))
	late := post()
	if late.StatusCode != 401 || len(late.Header.Values("Set-Cookie")) == 0 {
		t.Fatalf("reuso tardio %d %v", late.StatusCode, late.Header.Values("Set-Cookie"))
	}
	if r := c.json("POST", "/api/v1/auth/refresh", nil); r.status != 401 {
		t.Fatalf("família deveria ter sido revogada: %d", r.status)
	}
}
