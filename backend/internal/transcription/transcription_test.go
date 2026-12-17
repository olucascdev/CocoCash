package transcription

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestWhisper(t *testing.T) {
	tests := []struct {
		name    string
		handler http.HandlerFunc
		want    string
		wantErr error
	}{
		{"success", func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/inference" || r.Method != http.MethodPost {
				t.Errorf("request: %s %s", r.Method, r.URL.Path)
			}
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
			}
			for k, want := range map[string]string{"language": "pt", "response_format": "json", "temperature": "0"} {
				if r.FormValue(k) != want {
					t.Errorf("%s = %q", k, r.FormValue(k))
				}
			}
			if r.FormValue("translate") != "" {
				t.Error("unexpected translate field")
			}
			file, _, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
			} else {
				defer file.Close()
				b, _ := io.ReadAll(file)
				if string(b) != "wav" {
					t.Errorf("audio = %q", b)
				}
			}
			_, _ = io.WriteString(w, `{"text":" quinze reais "}`)
		}, "quinze reais", nil},
		{"unavailable", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }, "", ErrUnavailable},
		{"invalid json", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, `{`) }, "", ErrInvalidResponse},
		{"missing text", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, `{}`) }, "", ErrInvalidResponse},
		{"no speech", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, `{"text":" "}`) }, "", ErrNoSpeech},
		{"timeout", func(w http.ResponseWriter, r *http.Request) { time.Sleep(60 * time.Millisecond); w.WriteHeader(200) }, "", ErrTimeout},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(tc.handler)
			defer srv.Close()
			whisper, err := NewWhisper(srv.URL, "/inference", "", 20*time.Millisecond)
			if err != nil {
				t.Fatal(err)
			}
			got, err := whisper.Transcribe(context.Background(), []byte("wav"))
			if got != tc.want || !errors.Is(err, tc.wantErr) {
				t.Fatalf("got %q, %v; want %q, %v", got, err, tc.want, tc.wantErr)
			}
		})
	}
}

func TestWhisperConfiguredLanguage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.FormValue("language"); got != "es" {
			t.Errorf("language = %q, want es", got)
		}
		_, _ = io.WriteString(w, `{"text":"hola"}`)
	}))
	defer srv.Close()
	w, err := NewWhisper(srv.URL, "", "es", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := w.Transcribe(context.Background(), []byte("wav")); err != nil || got != "hola" {
		t.Fatalf("transcribe = %q, %v", got, err)
	}
}

func TestMockAndLimiter(t *testing.T) {
	ctx := context.Background()
	if got, err := (Mock{}).Transcribe(ctx, []byte("wav")); err != nil || got != "quinze reais" {
		t.Fatalf("default: %q %v", got, err)
	}
	path := filepath.Join(t.TempDir(), "transcript")
	if got, err := (Mock{TranscriptFile: path}).Transcribe(ctx, []byte("wav")); err != nil || got != "quinze reais" {
		t.Fatalf("missing file default: %q %v", got, err)
	}
	if _, err := (Mock{TranscriptFile: t.TempDir()}).Transcribe(ctx, []byte("wav")); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("other read error: %v", err)
	}
	for _, tc := range []struct {
		value   string
		wantErr error
	}{{"dez reais", nil}, {"__FAIL__", ErrUnavailable}, {" ", ErrNoSpeech}} {
		if err := os.WriteFile(path, []byte(tc.value), 0600); err != nil {
			t.Fatal(err)
		}
		_, err := (Mock{TranscriptFile: path}).Transcribe(ctx, []byte("wav"))
		if !errors.Is(err, tc.wantErr) {
			t.Fatalf("mock %q: %v", tc.value, err)
		}
	}
	l := NewLimiter(1, 5*time.Millisecond)
	release, err := l.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l.Acquire(ctx); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy: %v", err)
	}
	release()
	release()
	if done, err := l.Acquire(ctx); err != nil {
		t.Fatal(err)
	} else {
		done()
	}
}

func TestFFmpegNormalizer(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg unavailable")
	}
	t.Setenv("TMPDIR", t.TempDir())
	ctx := context.Background()
	cmd := exec.Command("ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "wav", "-")
	input, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	n := NewFFmpegNormalizer(10<<20, 2*time.Second)
	wav, err := n.Normalize(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := wavPCMBytes(wav); err != nil || got != 32000 {
		t.Fatalf("PCM bytes %d, %v", got, err)
	}
	if _, err := n.Normalize(ctx, []byte("corrupted")); !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("corrupted: %v", err)
	}
	if _, err := n.Normalize(ctx, nil); !errors.Is(err, ErrEmptyAudio) {
		t.Fatalf("empty: %v", err)
	}
	n.MaxDuration = 500 * time.Millisecond
	if _, err := n.Normalize(ctx, input); !errors.Is(err, ErrAudioTooLong) {
		t.Fatalf("long: %v", err)
	}
	n.MaxBytes = 3
	if _, err := n.Normalize(ctx, input); !errors.Is(err, ErrAudioTooLong) {
		t.Fatalf("bytes: %v", err)
	}
	if !AllowedMIME("audio/webm;codecs=opus") || AllowedMIME("text/plain") {
		t.Fatal("MIME allowlist")
	}
	entries, err := os.ReadDir(os.TempDir())
	if err != nil || len(entries) != 0 {
		t.Fatalf("temporary audio files remain: %v, %v", entries, err)
	}
}

func TestFFmpegAllowedFormatsAndPlaylists(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg unavailable")
	}
	n := NewFFmpegNormalizer(10<<20, 2*time.Second)
	for _, tc := range []struct{ name, format, codec string }{
		{"wav", "wav", "pcm_s16le"}, {"ogg", "ogg", "libvorbis"},
		{"webm", "webm", "libopus"}, {"mp4", "mp4", "aac"}, {"mpeg", "mp3", "libmp3lame"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "sample."+tc.name)
			cmd := exec.Command("ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", tc.codec, "-f", tc.format, path)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("generate audio: %v: %s", err, out)
			}
			input, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			wav, err := n.Normalize(context.Background(), input)
			if err != nil {
				t.Fatal(err)
			}
			if size, err := wavPCMBytes(wav); err != nil || size < 30000 {
				t.Fatalf("PCM bytes = %d, %v", size, err)
			}
		})
	}
	for name, playlist := range map[string]string{
		"hls":    "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:1,\nhttps://example.com/audio.ts\n",
		"concat": "ffconcat version 1.0\nfile '/etc/passwd'\n",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := n.Normalize(context.Background(), []byte(playlist)); !errors.Is(err, ErrInvalidAudio) {
				t.Fatalf("playlist: %v", err)
			}
		})
	}
}

func TestLimiterPerUserAndBoundedQueue(t *testing.T) {
	l := NewLimiter(2, 100*time.Millisecond)
	ctx := context.Background()
	first, err := l.AcquireUser(ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	bob, err := l.AcquireUser(ctx, "bob")
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		release func()
		err     error
	}
	waiters := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() { release, err := l.AcquireUser(ctx, "alice"); waiters <- result{release, err} }()
	}
	deadline := time.Now().Add(time.Second)
	for {
		l.mu.Lock()
		queued := l.users["alice"].refs
		l.mu.Unlock()
		if queued == 3 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("waiters did not queue")
		}
		time.Sleep(time.Millisecond)
	}
	if _, err := l.AcquireUser(ctx, "alice"); !errors.Is(err, ErrBusy) {
		t.Fatalf("fourth alice request: %v", err)
	}
	first()
	bob()
	for i := 0; i < 2; i++ {
		r := <-waiters
		if r.err != nil {
			t.Fatal(r.err)
		}
		r.release()
	}
}

func TestLimiterGlobalQueueBound(t *testing.T) {
	l := NewLimiter(1, time.Second)
	first, err := l.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			release, err := l.Acquire(context.Background())
			if release != nil {
				release()
			}
			results <- err
		}()
	}
	deadline := time.Now().Add(time.Second)
	for {
		l.mu.Lock()
		queued := l.waiting
		l.mu.Unlock()
		if queued == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("global waiters did not queue")
		}
		time.Sleep(time.Millisecond)
	}
	if _, err := l.Acquire(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("global queue overflow: %v", err)
	}
	first()
	for i := 0; i < 2; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
}

func TestLimiterContendedAcquireHonorsDeadline(t *testing.T) {
	for i := 0; i < 200; i++ {
		l := NewLimiter(1, 5*time.Millisecond)
		first, err := l.Acquire(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		started := make(chan struct{})
		result := make(chan error, 1)
		go func() {
			close(started)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
			defer cancel()
			release, err := l.Acquire(ctx)
			if release != nil {
				release()
			}
			result <- err
		}()
		<-started
		first()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
		release, err := l.Acquire(ctx)
		if release != nil {
			release()
		}
		cancel()
		if err != nil && !errors.Is(err, ErrBusy) && !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		select {
		case err := <-result:
			if err != nil && !errors.Is(err, ErrBusy) && !errors.Is(err, context.DeadlineExceeded) {
				t.Fatal(err)
			}
		case <-time.After(100 * time.Millisecond):
			t.Fatal("Acquire ignored maxWait/context deadline")
		}
	}
}
