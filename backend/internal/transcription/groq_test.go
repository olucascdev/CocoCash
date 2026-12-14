package transcription

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestGroqRequestAndSanitizedErrors(t *testing.T) {
	const secret = "private-test-key"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/openai/v1/audio/transcriptions" || r.Method != http.MethodPost {
			t.Errorf("route: %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer "+secret {
			t.Errorf("authorization = %q", got)
		}
		for field, want := range map[string]string{"model": "whisper-large-v3-turbo", "language": "pt", "response_format": "json", "temperature": "0"} {
			if got := r.FormValue(field); got != want {
				t.Errorf("%s = %q, want %q", field, got, want)
			}
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
		} else {
			defer file.Close()
			b, _ := io.ReadAll(file)
			if string(b) != "wav" {
				t.Errorf("file = %q", b)
			}
		}
		_, _ = io.WriteString(w, `{"text":" quinze reais ","x_groq":{"id":"abc"}}`)
	}))
	defer server.Close()
	g, err := NewGroq(server.URL+"/openai/v1", secret, "", "", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if text, err := g.Transcribe(context.Background(), []byte("wav")); err != nil || text != "quinze reais" {
		t.Fatalf("got %q, %v", text, err)
	}
	if _, err := NewGroq("https://example.com?key="+secret, secret, "", "", time.Second); err == nil || strings.Contains(err.Error(), secret) {
		t.Fatalf("constructor error leaked key: %v", err)
	}
}

type transcriberFunc func(context.Context, []byte) (string, error)

func (fn transcriberFunc) Transcribe(ctx context.Context, wav []byte) (string, error) {
	return fn(ctx, wav)
}

func TestGroqFallback(t *testing.T) {
	const secret = "private-test-key"
	tests := []struct {
		name          string
		status        int
		body          string
		delay         time.Duration
		wantText      string
		wantErr       error
		fallbackCalls int
	}{
		{"rate limited", 429, `{"error":"` + secret + `"}`, 0, "local", nil, 1},
		{"server error", 503, `{"error":"` + secret + `"}`, 0, "local", nil, 1},
		{"invalid json", 200, `{`, 0, "local", nil, 1},
		{"timeout", 200, `{"text":"late"}`, 60 * time.Millisecond, "local", nil, 1},
		{"no speech", 200, `{"text":" "}`, 0, "", ErrNoSpeech, 0},
		{"provider rejects 400", 400, `{"error":"bad audio"}`, 0, "local", nil, 1},
		{"provider rejects 413", 413, `{"error":"file too large"}`, 0, "local", nil, 1},
		{"provider rejects 401", 401, `{"error":"` + secret + `"}`, 0, "local", nil, 1},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.delay > 0 {
					time.Sleep(tc.delay)
				}
				if tc.status == 429 {
					w.Header().Set("Retry-After", "3")
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			g, err := NewGroq(server.URL+"/openai/v1", secret, "", "pt", 20*time.Millisecond)
			if err != nil {
				t.Fatal(err)
			}
			var logs bytes.Buffer
			calls := 0
			local := transcriberFunc(func(context.Context, []byte) (string, error) { calls++; return "local", nil })
			f := Fallback{Primary: g, Secondary: local, Logger: slog.New(slog.NewJSONHandler(&logs, nil))}
			got, err := f.Transcribe(context.Background(), []byte("wav"))
			if got != tc.wantText || !errors.Is(err, tc.wantErr) || calls != tc.fallbackCalls {
				t.Fatalf("text=%q err=%v fallback=%d", got, err, calls)
			}
			if strings.Contains(logs.String(), secret) || strings.Contains(logs.String(), "bad audio") {
				t.Fatalf("sensitive data in logs: %s", logs.String())
			}
			if tc.status == 429 && (!strings.Contains(logs.String(), "retry_after_ms") || !errors.Is((&RateLimitError{}), ErrBusy)) {
				t.Fatalf("rate-limit metadata missing: %s", logs.String())
			}
			if tc.status >= 400 && tc.status < 500 && tc.status != 429 && (!strings.Contains(logs.String(), `"outcome":"rejected"`) || !strings.Contains(logs.String(), `"http_status":`+strconv.Itoa(tc.status))) {
				t.Fatalf("provider rejection metadata missing: %s", logs.String())
			}
		})
	}
}

func TestGroqBothFailAndCanceledContext(t *testing.T) {
	primary := transcriberFunc(func(context.Context, []byte) (string, error) { return "", ErrUnavailable })
	calls := 0
	secondary := transcriberFunc(func(context.Context, []byte) (string, error) { calls++; return "", ErrTimeout })
	f := Fallback{Primary: primary, Secondary: secondary}
	if _, err := f.Transcribe(context.Background(), []byte("wav")); !errors.Is(err, ErrUnavailable) || calls != 1 {
		t.Fatalf("both failed: %v calls=%d", err, calls)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	primary = transcriberFunc(func(ctx context.Context, _ []byte) (string, error) { return "", ctx.Err() })
	f.Primary = primary
	if _, err := f.Transcribe(ctx, []byte("wav")); !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("canceled: %v calls=%d", err, calls)
	}
}

func TestGroqStatusMapping(t *testing.T) {
	for _, tc := range []struct {
		status int
		want   error
	}{{400, ErrProviderRejected}, {401, ErrProviderRejected}, {403, ErrProviderRejected}, {404, ErrProviderRejected}, {413, ErrProviderRejected}, {415, ErrProviderRejected}, {422, ErrProviderRejected}, {500, ErrUnavailable}} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, "private-test-key")
		}))
		g, err := NewGroq(server.URL, "private-test-key", "whisper-large-v3", "pt", time.Second)
		if err != nil {
			t.Fatal(err)
		}
		_, err = g.Transcribe(context.Background(), []byte("wav"))
		server.Close()
		if !errors.Is(err, tc.want) || strings.Contains(err.Error(), "private-test-key") {
			t.Fatalf("HTTP %d: %v", tc.status, err)
		}
	}
}
