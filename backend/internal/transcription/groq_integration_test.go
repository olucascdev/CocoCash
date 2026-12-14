package transcription

import (
	"context"
	"os"
	"testing"
	"time"
)

// Opt-in real API test. Supply a temporary WAV fixture outside the repository.
func TestGroqRealIntegration(t *testing.T) {
	key := os.Getenv("GROQ_API_KEY")
	if key == "" {
		t.Skip("GROQ_API_KEY not set")
	}
	path := os.Getenv("GROQ_INTEGRATION_WAV")
	if path == "" {
		t.Skip("GROQ_INTEGRATION_WAV not set")
	}
	wav, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewGroq(os.Getenv("GROQ_BASE_URL"), key, os.Getenv("GROQ_MODEL"), "pt", 15*time.Second)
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
	t.Log("Groq transcription returned nonempty text")
}
