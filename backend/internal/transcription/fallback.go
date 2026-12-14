package transcription

import (
	"context"
	"errors"
	"log/slog"
	"time"
)

// Fallback first tries Groq, then the local whisper.cpp server for transient
// failures. NoSpeech is a valid transcription outcome and never falls back.
type Fallback struct {
	Primary   Transcriber
	Secondary Transcriber
	Logger    *slog.Logger
}

func (f Fallback) Transcribe(ctx context.Context, wav []byte) (string, error) {
	if f.Primary == nil || f.Secondary == nil {
		return "", ErrUnavailable
	}
	// D-17 reserves at most 75 seconds for both providers together. The HTTP
	// handler owns the remaining request budget (queue and FFmpeg).
	ctx, cancel := context.WithTimeout(ctx, 75*time.Second)
	defer cancel()
	start := time.Now()
	text, err := f.Primary.Transcribe(ctx, wav)
	f.log("groq", start, err)
	if err == nil || errors.Is(err, ErrNoSpeech) {
		return text, err
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if !retryablePrimary(err) {
		return "", err
	}
	start = time.Now()
	text, err = f.Secondary.Transcribe(ctx, wav)
	f.log("whisper_local", start, err)
	if err == nil || errors.Is(err, ErrNoSpeech) {
		return text, err
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	return "", ErrUnavailable
}

func retryablePrimary(err error) bool {
	return errors.Is(err, ErrUnavailable) || errors.Is(err, ErrTimeout) ||
		errors.Is(err, ErrRateLimited) || errors.Is(err, ErrInvalidResponse) ||
		errors.Is(err, ErrProviderRejected)
}

func (f Fallback) log(provider string, start time.Time, err error) {
	if f.Logger == nil {
		return
	}
	outcome := "success"
	switch {
	case errors.Is(err, ErrNoSpeech):
		outcome = "no_speech"
	case errors.Is(err, ErrRateLimited):
		outcome = "rate_limited"
	case errors.Is(err, ErrProviderRejected):
		outcome = "rejected"
	case errors.Is(err, ErrTimeout):
		outcome = "timeout"
	case errors.Is(err, ErrInvalidResponse):
		outcome = "invalid_response"
	case errors.Is(err, ErrInvalidAudio), errors.Is(err, ErrEmptyAudio):
		outcome = "invalid_audio"
	case err != nil:
		outcome = "unavailable"
	}
	attrs := []any{"provider", provider, "duration_ms", time.Since(start).Milliseconds(), "outcome", outcome}
	var limited *RateLimitError
	if errors.As(err, &limited) && limited.RetryAfter > 0 {
		attrs = append(attrs, "retry_after_ms", limited.RetryAfter.Milliseconds())
	}
	var rejected *ProviderRejectedError
	if errors.As(err, &rejected) {
		attrs = append(attrs, "http_status", rejected.StatusCode)
	}
	f.Logger.Info("transcription attempt", attrs...)
}

var _ Transcriber = Fallback{}
