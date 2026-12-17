package httpapi

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/billing"
)

func jsonDecoder(r io.Reader) *json.Decoder {
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	return dec
}

func isSafeMethod(m string) bool {
	return m == http.MethodGet || m == http.MethodHead || m == http.MethodOptions
}

// originOK: Origin deve ser exatamente APP_ORIGIN; sem Origin, Referer deve começar com APP_ORIGIN/.
func (s *server) originOK(r *http.Request) bool {
	if o := r.Header.Get("Origin"); o != "" {
		return o == s.Config.Origin
	}
	ref := r.Header.Get("Referer")
	return ref != "" && (ref == s.Config.Origin || strings.HasPrefix(ref, s.Config.Origin+"/"))
}

// requireOrigin aplica só a verificação de origem (login, D-03).
func (s *server) requireOrigin() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !isSafeMethod(c.Request.Method) && !s.originOK(c.Request) {
			abortWithError(c, errCSRF)
			return
		}
		c.Next()
	}
}

// csrf aplica D-03 a métodos mutáveis: Origin + double-submit (X-CSRF-Token == cookie cc_csrf).
func (s *server) csrf() gin.HandlerFunc {
	return func(c *gin.Context) {
		if isSafeMethod(c.Request.Method) {
			c.Next()
			return
		}
		if !s.originOK(c.Request) {
			abortWithError(c, errCSRF)
			return
		}
		cookie, err := c.Cookie(cookieCSRF)
		header := c.GetHeader(headerCSRF)
		if err != nil || cookie == "" || header == "" ||
			subtle.ConstantTimeCompare([]byte(cookie), []byte(header)) != 1 {
			abortWithError(c, errCSRF)
			return
		}
		c.Next()
	}
}

// authenticate valida o access token do cookie, carrega o usuário do banco (papel, bloqueio e
// época da sessão valem na hora) e o define no contexto.
func (s *server) authenticate() gin.HandlerFunc {
	return func(c *gin.Context) {
		tok, err := c.Cookie(cookieAccess)
		if err != nil || tok == "" {
			abortWithError(c, errUnauthenticated)
			return
		}
		claims, err := s.Tokens.Verify(tok, s.now())
		if err != nil {
			abortWithError(c, errUnauthenticated)
			return
		}
		u, err := auth.GetUserByID(c.Request.Context(), s.DB, claims.UserID)
		if errors.Is(err, auth.ErrUserNotFound) || (err == nil && u.SessionEpoch != claims.SessionEpoch) {
			abortWithError(c, errUnauthenticated)
			return
		}
		if err != nil {
			abortWithError(c, err)
			return
		}
		if err := auth.Touch(c.Request.Context(), s.DB, u, s.now()); err != nil {
			s.Logger.Warn("last_seen_at não atualizado", "error", err.Error())
		}
		c.Set(ctxKeyUserID, u.ID)
		c.Set(ctxKeyUser, u)
		c.Next()
	}
}

func currentUser(c *gin.Context) auth.User {
	u, _ := c.MustGet(ctxKeyUser).(auth.User)
	return u
}

func (s *server) requireRole(role string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if currentUser(c).Role != role {
			abortWithError(c, errForbidden)
			return
		}
		c.Next()
	}
}

func (s *server) requireClient() gin.HandlerFunc { return s.requireRole(auth.RoleClient) }

func (s *server) requireAdmin() gin.HandlerFunc { return s.requireRole(auth.RoleAdmin) }

// blockReason devolve o motivo do bloqueio do usuário hoje ("" = liberado).
func (s *server) blockReason(u auth.User) string {
	a := billing.Account{Blocked: u.BlockedAt != nil, Exempt: u.BillingExempt, DueDate: u.DueDate}
	return a.Reason(billing.Today(s.now(), s.Config.Timezone))
}

// requireActive recusa escritas de conta bloqueada. Depende de authenticate.
func (s *server) requireActive() gin.HandlerFunc {
	return func(c *gin.Context) {
		if s.blockReason(currentUser(c)) != "" {
			abortWithError(c, errAccountBlocked)
			return
		}
		c.Next()
	}
}

func userID(c *gin.Context) string { return c.GetString(ctxKeyUserID) }

func randomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func (s *server) setCookie(c *gin.Context, name, value, path string, maxAge time.Duration, httpOnly bool) {
	ck := &http.Cookie{
		Name: name, Value: value, Path: path, HttpOnly: httpOnly,
		Secure: s.Config.CookieSecure, SameSite: http.SameSiteStrictMode,
	}
	if maxAge > 0 {
		ck.MaxAge = int(maxAge.Seconds())
		ck.Expires = s.now().Add(maxAge)
	} else {
		ck.MaxAge = -1
		ck.Expires = time.Unix(0, 0)
	}
	http.SetCookie(c.Writer, ck)
}

// setSessionCookies emite access, refresh e um novo token CSRF.
func (s *server) setSessionCookies(c *gin.Context, access, refresh string) error {
	csrf, err := randomToken()
	if err != nil {
		return err
	}
	s.setCookie(c, cookieAccess, access, "/api", s.Config.AccessTTL, true)
	s.setCookie(c, cookieRefresh, refresh, "/api/v1/auth", s.Config.RefreshTTL, true)
	s.setCookie(c, cookieCSRF, csrf, "/", s.Config.RefreshTTL, false)
	return nil
}

func (s *server) clearSessionCookies(c *gin.Context) {
	s.setCookie(c, cookieAccess, "", "/api", 0, true)
	s.setCookie(c, cookieRefresh, "", "/api/v1/auth", 0, true)
	s.setCookie(c, cookieCSRF, "", "/", 0, false)
}
