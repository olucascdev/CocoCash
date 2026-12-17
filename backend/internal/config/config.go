// Package config carrega e valida a configuração do backend a partir de variáveis de ambiente.
package config

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env      string // production | development | test
	Origin   string // origem pública única (scheme://host[:port])
	Port     string
	Timezone *time.Location

	SQLitePath string

	// Cobrança (opcionais; vazio = a tela esconde).
	BillingPixKey   string
	BillingWhatsapp string

	JWTSecret    []byte
	AccessTTL    time.Duration
	RefreshTTL   time.Duration
	CookieSecure bool

	Transcriber          string // whisper | mock
	WhisperBaseURL       string
	WhisperInferencePath string
	WhisperLanguage      string
	WhisperTimeout       time.Duration
	WhisperConcurrency   int
	WhisperQueueWait     time.Duration
	MockTranscriptFile   string
	AudioNormalize       bool
	GroqAPIKey           string
	GroqBaseURL          string
	GroqModel            string
	GroqTimeout          time.Duration

	MaxAudioBytes         int64
	MaxAudioDuration      time.Duration
	MaxSaleCents          int64
	SoldAtFutureTolerance time.Duration
	SoldAtMaxAge          time.Duration
}

func (c *Config) IsProduction() bool { return c.Env == "production" }

// Load lê a configuração de os.Getenv.
func Load() (*Config, error) { return LoadFrom(os.Getenv) }

// LoadFrom permite injetar a fonte das variáveis (testes).
func LoadFrom(get func(string) string) (*Config, error) {
	var errs []string
	str := func(key, def string) string {
		if v := strings.TrimSpace(get(key)); v != "" {
			return v
		}
		return def
	}
	dur := func(key, def string) time.Duration {
		v := str(key, def)
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			errs = append(errs, fmt.Sprintf("%s inválido: %q", key, v))
		}
		return d
	}
	integer := func(key string, def int64) int64 {
		v := str(key, strconv.FormatInt(def, 10))
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			errs = append(errs, fmt.Sprintf("%s inválido: %q", key, v))
		}
		return n
	}
	boolean := func(key string, def bool) bool {
		v := str(key, strconv.FormatBool(def))
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s inválido: %q", key, v))
		}
		return b
	}

	c := &Config{}
	c.Env = str("APP_ENV", "production")
	switch c.Env {
	case "production", "development", "test":
	default:
		errs = append(errs, fmt.Sprintf("APP_ENV inválido: %q", c.Env))
	}

	c.Origin = strings.TrimRight(str("APP_ORIGIN", ""), "/")
	if c.Origin == "" {
		errs = append(errs, "APP_ORIGIN é obrigatório")
	} else if u, err := url.Parse(c.Origin); err != nil || u.Scheme == "" || u.Host == "" || u.Path != "" {
		errs = append(errs, "APP_ORIGIN deve ser uma origem no formato scheme://host[:porta]")
	} else if c.Env == "production" && u.Scheme != "https" {
		errs = append(errs, "APP_ORIGIN deve usar https em produção")
	}

	c.Port = str("APP_PORT", "8080")
	tz := str("APP_TIMEZONE", "America/Sao_Paulo")
	loc, err := time.LoadLocation(tz)
	if err != nil {
		errs = append(errs, fmt.Sprintf("APP_TIMEZONE inválido: %q", tz))
	}
	c.Timezone = loc

	c.SQLitePath = str("SQLITE_PATH", "/data/cococash.db")
	c.BillingPixKey = str("BILLING_PIX_KEY", "")
	c.BillingWhatsapp = str("BILLING_WHATSAPP", "")

	secret := get("JWT_SECRET")
	if len(secret) < 32 {
		errs = append(errs, "JWT_SECRET é obrigatório e deve ter pelo menos 32 bytes")
	}
	c.JWTSecret = []byte(secret)
	c.AccessTTL = dur("JWT_ACCESS_TTL", "15m")
	c.RefreshTTL = dur("REFRESH_TTL", "720h")
	c.CookieSecure = boolean("COOKIE_SECURE", true)
	if c.Env == "production" && !c.CookieSecure {
		errs = append(errs, "COOKIE_SECURE=false não é permitido em produção")
	}

	c.Transcriber = str("TRANSCRIBER", "whisper")
	c.WhisperBaseURL = strings.TrimRight(str("WHISPER_BASE_URL", ""), "/")
	c.WhisperInferencePath = str("WHISPER_INFERENCE_PATH", "/inference")
	c.WhisperLanguage = str("WHISPER_LANGUAGE", "pt")
	c.WhisperTimeout = dur("WHISPER_TIMEOUT", "60s")
	c.WhisperConcurrency = int(integer("WHISPER_MAX_CONCURRENCY", 1))
	c.WhisperQueueWait = dur("WHISPER_QUEUE_WAIT", "10s")
	c.MockTranscriptFile = str("MOCK_TRANSCRIPT_FILE", "")
	c.AudioNormalize = boolean("AUDIO_NORMALIZE", true)
	c.GroqAPIKey = strings.TrimSpace(get("GROQ_API_KEY"))
	c.GroqBaseURL = str("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
	c.GroqModel = str("GROQ_MODEL", "whisper-large-v3-turbo")
	c.GroqTimeout = 15 * time.Second
	switch c.Transcriber {
	case "whisper":
		if c.WhisperBaseURL == "" {
			errs = append(errs, "WHISPER_BASE_URL é obrigatório quando TRANSCRIBER=whisper")
		} else if u, err := url.Parse(c.WhisperBaseURL); err != nil || u.Scheme == "" || u.Host == "" {
			errs = append(errs, "WHISPER_BASE_URL inválido")
		}
		if !strings.HasPrefix(c.WhisperInferencePath, "/") {
			errs = append(errs, "WHISPER_INFERENCE_PATH deve começar com /")
		}
	case "mock":
		if c.Env == "production" {
			errs = append(errs, "TRANSCRIBER=mock não é permitido em produção")
		}
	default:
		errs = append(errs, fmt.Sprintf("TRANSCRIBER inválido: %q", c.Transcriber))
	}
	if c.GroqAPIKey != "" && c.Transcriber == "whisper" {
		c.GroqTimeout = dur("GROQ_TIMEOUT", "15s")
		u, err := url.Parse(c.GroqBaseURL)
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (c.Env == "production" && u.Scheme != "https") {
			errs = append(errs, "GROQ_BASE_URL inválido (HTTPS obrigatório em produção)")
		}
		if c.GroqModel != "whisper-large-v3-turbo" && c.GroqModel != "whisper-large-v3" {
			errs = append(errs, "GROQ_MODEL inválido")
		}
		if c.GroqTimeout+c.WhisperTimeout > 75*time.Second {
			errs = append(errs, "GROQ_TIMEOUT + WHISPER_TIMEOUT deve ser <= 75s (D-17)")
		}
	}

	c.MaxAudioBytes = integer("MAX_AUDIO_BYTES", 10*1024*1024)
	c.MaxAudioDuration = time.Duration(integer("MAX_AUDIO_DURATION_SECONDS", 15)) * time.Second
	c.MaxSaleCents = integer("MAX_SALE_CENTS", 1_000_000)
	c.SoldAtFutureTolerance = dur("SOLD_AT_FUTURE_TOLERANCE", "10m")
	c.SoldAtMaxAge = dur("SOLD_AT_MAX_AGE", "2160h")

	if len(errs) > 0 {
		return nil, errors.New("configuração inválida: " + strings.Join(errs, "; "))
	}
	return c, nil
}
