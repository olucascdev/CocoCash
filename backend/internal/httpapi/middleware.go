package httpapi

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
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

// authenticate valida o access token do cookie e define o usuário do contexto.
func (s *server) authenticate() gin.HandlerFunc {
	return func(c *gin.Context) {
		tok, err := c.Cookie(cookieAccess)
		if err != nil || tok == "" {
			abortWithError(c, errUnauthenticated)
			return
		}
		uid, err := s.Tokens.Verify(tok, s.now())
		if err != nil {
			abortWithError(c, errUnauthenticated)
			return
		}
		c.Set(ctxKeyUserID, uid)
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
