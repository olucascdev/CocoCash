package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"runtime/debug"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/config"
	"github.com/cococash/backend/internal/sales"
	"github.com/cococash/backend/internal/transcription"
	"github.com/cococash/backend/internal/voice"
)

const (
	ctxKeyUserID      = "cc.user_id"
	ctxKeyUser        = "cc.user"
	ctxKeyErrCode     = "cc.err_code"
	ctxKeyInternalErr = "cc.internal_err"
	ctxKeyOpID        = "cc.operation_id"

	cookieAccess  = "cc_access"
	cookieRefresh = "cc_refresh"
	cookieCSRF    = "cc_csrf"
	headerCSRF    = "X-CSRF-Token"

	maxJSONBody = 16 << 10
)

// Limiter limita a concorrência de transcrição.
type Limiter interface {
	Acquire(ctx context.Context) (release func(), err error)
}

// Deps reúne as dependências da API.
type Deps struct {
	Config       *config.Config
	DB           *sql.DB
	Tokens       auth.TokenIssuer
	Sessions     auth.Sessions
	LoginLimiter *auth.LoginLimiter
	Sales        *sales.Service
	Voice        *voice.Service
	Transcriber  transcription.Transcriber
	Normalizer   transcription.Normalizer // nil = envia o áudio original
	Limiter      Limiter
	Logger       *slog.Logger
	Now          func() time.Time
	// VoiceDeadline: orçamento do POST /voice (0 = 100 s, D-17). Injetável em testes.
	VoiceDeadline time.Duration
	// AfterRotate roda entre a rotação do refresh e a emissão do access token (só testes).
	AfterRotate func()
}

type server struct{ Deps }

func (s *server) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// privateProxies: apenas proxies em rede privada/loopback (Next.js, Traefik) podem
// informar o IP do cliente via X-Forwarded-For. O backend não é exposto publicamente.
var privateProxies = []string{"127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"}

// NewRouter monta o roteador Gin.
func NewRouter(d Deps) (*gin.Engine, error) {
	if d.Logger == nil {
		d.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	s := &server{d}
	r := gin.New()
	r.HandleMethodNotAllowed = true
	r.ContextWithFallback = true
	if err := r.SetTrustedProxies(privateProxies); err != nil {
		return nil, err
	}
	r.Use(s.recovery(), s.requestLog(), securityHeaders())
	r.NoRoute(func(c *gin.Context) { abortWithError(c, errNotFound) })
	r.NoMethod(func(c *gin.Context) { abortWithError(c, errMethodNotAllowed) })

	r.GET("/healthz", s.healthz)

	v1 := r.Group("/api/v1")
	v1.Use(noStore())

	a := v1.Group("/auth")
	a.POST("/login", s.requireOrigin(), s.login)
	a.POST("/refresh", s.csrf(), s.refresh)
	a.POST("/logout", s.csrf(), s.logout)
	a.GET("/me", s.authenticate(), s.me)

	p := v1.Group("", s.authenticate(), s.csrf(), s.requireClient())
	active := s.requireActive()
	p.POST("/voice", active, s.postVoice)
	p.GET("/voice/reviews", s.listReviews)
	p.GET("/voice/:id", s.getVoice)
	p.POST("/voice/:id/resolve", active, s.resolveVoice)
	p.POST("/voice/:id/discard", s.discardVoice)

	p.POST("/sales", active, s.createManualSale)
	p.GET("/sales", s.listSales)
	p.GET("/sales/manual/:operation_id", s.getManualSale)
	p.GET("/sales/:id", s.getSale)
	p.PATCH("/sales/:id", active, s.patchSale)
	p.POST("/sales/:id/cancel", active, s.cancelSale)

	p.GET("/reports", s.report)
	p.GET("/reports/summary", s.summary)

	s.registerFiado(p)
	s.registerExpenses(p)

	s.registerAdmin(v1.Group("/admin", s.authenticate(), s.csrf(), s.requireAdmin()))
	return r, nil
}

// recovery converte panics em 500 genérico, sem stack trace para o cliente.
func (s *server) recovery() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			if rec := recover(); rec != nil {
				if rec == http.ErrAbortHandler {
					panic(rec)
				}
				s.Logger.Error("panic", "route", c.FullPath(), "stack", string(debug.Stack()))
				if !c.Writer.Written() {
					abortWithError(c, errInternal)
				} else {
					c.Abort()
				}
			}
		}()
		c.Next()
	}
}

// requestLog registra método, rota (template, sem parâmetros/query), status, duração,
// código de erro e operation_id. Nunca corpo, cookies, tokens, áudio ou transcrição.
func (s *server) requestLog() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		route := c.FullPath()
		if route == "" {
			route = "(no route)"
		}
		attrs := []any{"method", c.Request.Method, "route", route, "status", c.Writer.Status(),
			"duration_ms", time.Since(start).Milliseconds()}
		if v, ok := c.Get(ctxKeyErrCode); ok {
			attrs = append(attrs, "error_code", v)
		}
		if v, ok := c.Get(ctxKeyInternalErr); ok {
			attrs = append(attrs, "internal_error", v)
		}
		if v, ok := c.Get(ctxKeyOpID); ok {
			attrs = append(attrs, "operation_id", v)
		}
		level := slog.LevelInfo
		if c.Writer.Status() >= 500 {
			level = slog.LevelError
		}
		s.Logger.Log(c.Request.Context(), level, "http", attrs...)
	}
}

func securityHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		c.Next()
	}
}

func noStore() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Next()
	}
}

func (s *server) healthz(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	var one int
	if err := s.DB.QueryRowContext(ctx, "SELECT 1").Scan(&one); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"status": "unavailable"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// bindJSON decodifica um corpo JSON pequeno e estrito.
func bindJSON(c *gin.Context, dst any) error {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxJSONBody)
	dec := jsonDecoder(c.Request.Body)
	if err := dec.Decode(dst); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return errBodyTooLarge
		}
		return errInvalidRequest
	}
	if dec.More() {
		return errInvalidRequest
	}
	return nil
}
