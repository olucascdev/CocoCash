package transcription

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

var (
	ErrUnavailable     = errors.New("transcription unavailable")
	ErrTimeout         = errors.New("transcription timeout")
	ErrInvalidResponse = errors.New("invalid transcription response")
	ErrInvalidAudio    = errors.New("invalid audio")
	ErrEmptyAudio      = errors.New("empty audio")
	ErrAudioTooLong    = errors.New("audio too long")
	ErrNoSpeech        = errors.New("no speech")
	ErrBusy            = errors.New("transcription busy")
)

type Transcriber interface {
	Transcribe(ctx context.Context, wav []byte) (string, error)
}
type Normalizer interface {
	Normalize(ctx context.Context, audio []byte) ([]byte, error)
}

type Whisper struct {
	URL      string
	Client   *http.Client
	Timeout  time.Duration
	Language string
}

// NewWhisper validates the base URL and joins it with the configured inference path.
func NewWhisper(baseURL, inferencePath, language string, timeout time.Duration) (*Whisper, error) {
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("invalid Whisper base URL")
	}
	if inferencePath == "" {
		inferencePath = "/inference"
	}
	if !strings.HasPrefix(inferencePath, "/") {
		return nil, fmt.Errorf("invalid Whisper inference path")
	}
	if timeout <= 0 {
		return nil, fmt.Errorf("invalid Whisper timeout")
	}
	language = strings.TrimSpace(language)
	if language == "" {
		language = "pt"
	}
	u.Path = strings.TrimRight(u.Path, "/") + inferencePath
	return &Whisper{URL: u.String(), Client: &http.Client{}, Timeout: timeout, Language: language}, nil
}

func (w *Whisper) Transcribe(ctx context.Context, wav []byte) (string, error) {
	if len(wav) == 0 {
		return "", ErrEmptyAudio
	}
	ctx, cancel := context.WithTimeout(ctx, w.Timeout)
	defer cancel()
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	f, err := m.CreateFormFile("file", "audio.wav")
	if err != nil {
		return "", fmt.Errorf("multipart file: %w", err)
	}
	if _, err = f.Write(wav); err != nil {
		return "", fmt.Errorf("multipart audio: %w", err)
	}
	for k, v := range map[string]string{"language": w.Language, "response_format": "json", "temperature": "0"} {
		if err = m.WriteField(k, v); err != nil {
			return "", fmt.Errorf("multipart field: %w", err)
		}
	}
	if err = m.Close(); err != nil {
		return "", fmt.Errorf("multipart close: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.URL, &body)
	if err != nil {
		return "", fmt.Errorf("Whisper request: %w", err)
	}
	req.Header.Set("Content-Type", m.FormDataContentType())
	client := w.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", fmt.Errorf("%w: %v", ErrTimeout, err)
		}
		return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("%w: HTTP %d", ErrUnavailable, resp.StatusCode)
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

type Mock struct{ TranscriptFile string }

func (m Mock) Transcribe(ctx context.Context, wav []byte) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(wav) == 0 {
		return "", ErrEmptyAudio
	}
	text := "quinze reais"
	if m.TranscriptFile != "" {
		data, err := os.ReadFile(m.TranscriptFile)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("%w: mock transcript file: %v", ErrUnavailable, err)
		}
		if err == nil {
			text = strings.TrimSpace(string(data))
		}
	}
	if text == "__FAIL__" {
		return "", ErrUnavailable
	}
	if text == "" {
		return "", ErrNoSpeech
	}
	return text, nil
}
