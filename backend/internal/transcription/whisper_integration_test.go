package transcription

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// Opt in with WHISPER_INTEGRATION_URL and a temporary 16 kHz mono WAV path.
// Generated speech fixtures are intentionally kept outside the repository.
func TestWhisperRealIntegration(t *testing.T) {
	baseURL := os.Getenv("WHISPER_INTEGRATION_URL")
	wavPath := os.Getenv("WHISPER_INTEGRATION_WAV")
	if baseURL == "" || wavPath == "" {
		t.Skip("set WHISPER_INTEGRATION_URL and WHISPER_INTEGRATION_WAV")
	}
	wav, err := os.ReadFile(wavPath)
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewWhisper(baseURL, "/inference", "pt", 2*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	text, err := client.Transcribe(context.Background(), wav)
	if err != nil {
		t.Fatal(err)
	}
	if text == "" {
		t.Fatal("empty transcription")
	}
	if want := os.Getenv("WHISPER_INTEGRATION_CONTAINS"); want != "" && !strings.Contains(strings.ToLower(text), strings.ToLower(want)) {
		t.Fatalf("transcription %q does not contain %q", text, want)
	}
	t.Logf("real Whisper transcription: %q", text)
}
