package transcription

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const DefaultGroqBaseURL = "https://api.groq.com/openai/v1"
const DefaultGroqModel = "whisper-large-v3-turbo"

// ErrRateLimited identifies Groq HTTP 429. It also matches ErrBusy.
var ErrRateLimited = errors.New("transcription rate limited")

// ErrProviderRejected means Groq rejected a normalized WAV request. The
// rejection may reflect provider configuration or account limits, so local
// transcription should still be attempted.
var ErrProviderRejected = errors.New("transcription provider rejected request")

// ProviderRejectedError exposes only the HTTP status, never the response body.
type ProviderRejectedError struct{ StatusCode int }

func (e *ProviderRejectedError) Error() string        { return ErrProviderRejected.Error() }
func (e *ProviderRejectedError) Is(target error) bool { return target == ErrProviderRejected }

// RateLimitError carries a safe Retry-After duration for operational logging.
// The upstream response body and authentication key are never retained.
type RateLimitError struct{ RetryAfter time.Duration }

func (e *RateLimitError) Error() string        { return ErrRateLimited.Error() }
func (e *RateLimitError) Is(target error) bool { return target == ErrRateLimited || target == ErrBusy }

type Groq struct {
	URL      string
	APIKey   string
	Model    string
	Language string
	Timeout  time.Duration
	Client   *http.Client
}

// NewGroq creates a client for Groq's OpenAI-compatible transcription endpoint.
// baseURL is the API root, normally https://api.groq.com/openai/v1.
func NewGroq(baseURL, apiKey, model, language string, timeout time.Duration) (*Groq, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, errors.New("GROQ_API_KEY is required")
	}
	if baseURL == "" {
		baseURL = DefaultGroqBaseURL
	}
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("invalid GROQ_BASE_URL")
	}
	if model == "" {
		model = DefaultGroqModel
	}
	if model != "whisper-large-v3-turbo" && model != "whisper-large-v3" {
		return nil, errors.New("invalid GROQ_MODEL")
	}
	if timeout <= 0 {
		return nil, errors.New("invalid GROQ_TIMEOUT")
	}
	if language == "" {
		language = "pt"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/audio/transcriptions"
	return &Groq{URL: u.String(), APIKey: apiKey, Model: model, Language: language, Timeout: timeout, Client: &http.Client{}}, nil
}

func (g *Groq) Transcribe(ctx context.Context, wav []byte) (string, error) {
	if len(wav) == 0 {
		return "", ErrEmptyAudio
	}
	ctx, cancel := context.WithTimeout(ctx, g.Timeout)
	defer cancel()
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	f, err := m.CreateFormFile("file", "audio.wav")
	if err != nil {
		return "", ErrUnavailable
	}
	if _, err = f.Write(wav); err != nil {
		return "", ErrUnavailable
	}
	for key, value := range map[string]string{
		"model": g.Model, "language": g.Language, "response_format": "json", "temperature": "0",
	} {
		if err := m.WriteField(key, value); err != nil {
			return "", ErrUnavailable
		}
	}
	if err := m.Close(); err != nil {
		return "", ErrUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.URL, &body)
	if err != nil {
		return "", ErrUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+g.APIKey)
	req.Header.Set("Content-Type", m.FormDataContentType())
	client := g.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", ErrTimeout
		}
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", ErrUnavailable
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusTooManyRequests:
		return "", &RateLimitError{RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	if resp.StatusCode >= 400 && resp.StatusCode < 500 {
		return "", &ProviderRejectedError{StatusCode: resp.StatusCode}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", ErrUnavailable
	}
	var result struct {
		Text *string `json:"text"`
	}
	dec := json.NewDecoder(io.LimitReader(resp.Body, 1<<20))
	if err := dec.Decode(&result); err != nil || result.Text == nil {
		return "", ErrInvalidResponse
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return "", ErrInvalidResponse
	}
	text := strings.TrimSpace(*result.Text)
	if text == "" {
		return "", ErrNoSpeech
	}
	return text, nil
}

func parseRetryAfter(value string) time.Duration {
	if seconds, err := strconv.Atoi(value); err == nil && seconds > 0 && seconds <= 86400 {
		return time.Duration(seconds) * time.Second
	}
	if at, err := http.ParseTime(value); err == nil {
		d := time.Until(at)
		if d > 0 && d <= 24*time.Hour {
			return d
		}
	}
	return 0
}

var _ Transcriber = (*Groq)(nil)
