package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// syncBuf é um buffer seguro para logs escritos por goroutines.
type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) lines(t *testing.T) []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(s.b.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("log não-JSON: %q", l)
		}
		out = append(out, m)
	}
	return out
}

func (s *syncBuf) raw() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func voiceStages(lines []map[string]any, opID string) map[string]map[string]any {
	st := map[string]map[string]any{}
	for _, l := range lines {
		if l["msg"] == "voice" && l["operation_id"] == opID {
			st[l["stage"].(string)] = l
		}
	}
	return st
}

func TestVoiceStageLogs(t *testing.T) {
	e := newEnv(t)
	buf := &syncBuf{}
	e.rebuild(func(d *Deps) { d.Logger = slog.New(slog.NewJSONHandler(buf, nil)) })
	c := e.client()
	c.login("a@example.com")
	e.tr.set("quinze reais", nil)
	op := uuid.NewString()
	if r := c.voice(op, "2026-12-14T14:00:00-03:00"); r.status != 201 {
		t.Fatalf("voice %d %s", r.status, r.raw)
	}
	st := voiceStages(buf.lines(t), op)
	for _, want := range []string{"received", "lookup", "limiter", "transcribe", "record", "done"} {
		if st[want] == nil {
			t.Fatalf("etapa %q ausente; logs: %s", want, buf.raw())
		}
	}
	if st["done"]["outcome"] != "created" || st["done"]["total_ms"] == nil || st["transcribe"]["transcribe_ms"] == nil {
		t.Fatalf("done/transcribe incompletos: %v %v", st["done"], st["transcribe"])
	}
	// reenvio do mesmo UUID → replayed, sem transcrever de novo
	if r := c.voice(op, "2026-12-14T14:00:00-03:00"); r.status != 200 {
		t.Fatalf("replay %d", r.status)
	}
	st = voiceStages(buf.lines(t), op)
	if st["done"]["outcome"] != "replayed" {
		t.Fatalf("replay outcome %v", st["done"])
	}
	// privacidade: nada de transcrição, áudio, valor ou tokens
	raw := buf.raw()
	for _, bad := range []string{"quinze", "fake-audio-bytes", "cc_access", "cc_refresh", c.cookie("cc_csrf")} {
		if strings.Contains(raw, bad) {
			t.Fatalf("log vazou %q: %s", bad, raw)
		}
	}
}

func TestVoiceDeadline(t *testing.T) {
	e := newEnv(t)
	buf := &syncBuf{}
	e.rebuild(func(d *Deps) {
		d.Logger = slog.New(slog.NewJSONHandler(buf, nil))
		d.VoiceDeadline = 300 * time.Millisecond
	})
	c := e.client()
	c.login("a@example.com")
	// O adaptador ignora o contexto e demora mais que o orçamento.
	e.tr.mu.Lock()
	e.tr.delay = 2 * time.Second
	e.tr.mu.Unlock()
	before := e.countOps()
	op := uuid.NewString()
	start := time.Now()
	r := c.voice(op, "2026-12-14T14:00:00-03:00")
	took := time.Since(start)
	if r.status != 504 || r.errCode() != "transcription_timeout" || r.body["error"].(map[string]any)["retryable"] != true {
		t.Fatalf("deadline %d %s", r.status, r.raw)
	}
	if took > 1500*time.Millisecond {
		t.Fatalf("handler não respeitou o prazo: %v", took)
	}
	st := voiceStages(buf.lines(t), op)
	if st["done"]["outcome"] != "transcription_timeout" || st["abandoned"] == nil {
		t.Fatalf("logs do timeout: %s", buf.raw())
	}
	// o transcritor lento termina depois: nada pode ser registrado
	time.Sleep(2200 * time.Millisecond)
	if e.countOps() != before || e.countSales() != 0 {
		t.Fatal("timeout registrou operação/venda")
	}
	// mesmo UUID depois, com transcritor normal → processa uma única vez
	e.tr.mu.Lock()
	e.tr.delay = 0
	e.tr.mu.Unlock()
	if r := c.voice(op, "2026-12-14T14:00:00-03:00"); r.status != 201 || r.body["status"] != "accepted" {
		t.Fatalf("reenvio após timeout %d %s", r.status, r.raw)
	}
	if e.countSales() != 1 {
		t.Fatalf("vendas = %d", e.countSales())
	}
}
