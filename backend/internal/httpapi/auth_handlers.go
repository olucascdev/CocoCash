package httpapi

import (
	"errors"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/auth"
)

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func userJSON(u auth.User) gin.H {
	return gin.H{"user": gin.H{"id": u.ID, "email": u.Email, "name": u.Name}}
}

func (s *server) issueSession(c *gin.Context, userID, refresh string) error {
	access, _, err := s.Tokens.Issue(userID, s.now())
	if err != nil {
		return err
	}
	return s.setSessionCookies(c, access, refresh)
}

func (s *server) login(c *gin.Context) {
	var req loginRequest
	if err := bindJSON(c, &req); err != nil {
		abortWithError(c, err)
		return
	}
	if req.Email == "" || req.Password == "" || len(req.Email) > 254 || len(req.Password) > 256 {
		abortWithError(c, errInvalidRequest)
		return
	}
	ip := c.ClientIP()
	key := strings.ToLower(strings.TrimSpace(req.Email))
	now := s.now()
	if ok, wait := s.LoginLimiter.Allow(ip, key, now); !ok {
		abortWithError(c, errTooManyAttempts(int(math.Ceil(wait.Seconds()))))
		return
	}
	u, err := auth.Authenticate(c.Request.Context(), s.DB, req.Email, req.Password)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		s.LoginLimiter.Fail(ip, key, now)
		abortWithError(c, errInvalidCreds)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	s.LoginLimiter.Success(ip, key)
	refresh, err := s.Sessions.Create(c.Request.Context(), u.ID, now)
	if err != nil {
		abortWithError(c, err)
		return
	}
	if err := s.issueSession(c, u.ID, refresh); err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, userJSON(u))
}

func (s *server) refresh(c *gin.Context) {
	tok, _ := c.Cookie(cookieRefresh)
	uid, newRefresh, err := s.Sessions.Rotate(c.Request.Context(), tok, s.now())
	if errors.Is(err, auth.ErrRefreshSuperseded) {
		// Renovação concorrente: NÃO limpar cookies (apagaria os novos da outra requisição).
		abortWithError(c, errRefreshSuperseded)
		return
	}
	if errors.Is(err, auth.ErrInvalidRefresh) {
		s.clearSessionCookies(c)
		abortWithError(c, errRefreshInvalid)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	u, err := auth.GetUserByID(c.Request.Context(), s.DB, uid)
	if errors.Is(err, auth.ErrUserNotFound) {
		s.clearSessionCookies(c)
		abortWithError(c, errRefreshInvalid)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	if err := s.issueSession(c, u.ID, newRefresh); err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, userJSON(u))
}

func (s *server) logout(c *gin.Context) {
	if tok, err := c.Cookie(cookieRefresh); err == nil {
		if err := s.Sessions.Revoke(c.Request.Context(), tok, s.now()); err != nil {
			abortWithError(c, err)
			return
		}
	}
	s.clearSessionCookies(c)
	c.Status(http.StatusNoContent)
}

func (s *server) me(c *gin.Context) {
	u, err := auth.GetUserByID(c.Request.Context(), s.DB, userID(c))
	if errors.Is(err, auth.ErrUserNotFound) {
		abortWithError(c, errUnauthenticated)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, userJSON(u))
}
