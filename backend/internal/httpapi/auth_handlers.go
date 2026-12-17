package httpapi

import (
	"errors"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/billing"
)

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// userJSON é a identidade devolvida por login, refresh e me; billing é null para admin.
func (s *server) userJSON(u auth.User) gin.H {
	var bill gin.H
	if u.Role == auth.RoleClient {
		reason := s.blockReason(u)
		var why, due, days any
		if reason != "" {
			why = reason
		}
		if u.DueDate != "" {
			due = u.DueDate
			if n, ok := billing.DaysUntil(billing.Today(s.now(), s.Config.Timezone), u.DueDate); ok {
				days = n
			}
		}
		bill = gin.H{
			"blocked": reason != "", "reason": why, "exempt": u.BillingExempt, "due_date": due, "days_until_due": days,
			"monthly_fee_cents": u.MonthlyFeeCents, "pix_key": s.Config.BillingPixKey, "whatsapp": s.Config.BillingWhatsapp,
		}
	}
	return gin.H{"user": gin.H{"id": u.ID, "email": u.Email, "name": u.Name, "role": u.Role, "billing": bill}}
}

func (s *server) issueSession(c *gin.Context, u auth.User, refresh string) error {
	access, _, err := s.Tokens.Issue(u.ID, u.SessionEpoch, s.now())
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
	key, err := auth.NormalizeLogin(req.Email)
	if err != nil {
		key = strings.ToLower(strings.TrimSpace(req.Email))
	}
	now := s.now()
	if ok, wait := s.LoginLimiter.Attempt(ip, key, now); !ok {
		abortWithError(c, errTooManyAttempts(int(math.Ceil(wait.Seconds()))))
		return
	}
	u, err := auth.Authenticate(c.Request.Context(), s.DB, req.Email, req.Password)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		abortWithError(c, errInvalidCreds)
		return
	}
	if err != nil {
		s.LoginLimiter.Refund(ip, key)
		abortWithError(c, err)
		return
	}
	s.LoginLimiter.Success(ip, key)
	refresh, err := s.Sessions.CreateForLogin(c.Request.Context(), u, now)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		abortWithError(c, errInvalidCreds)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	if err := s.issueSession(c, u, refresh); err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, s.userJSON(u))
}

func (s *server) refresh(c *gin.Context) {
	tok, _ := c.Cookie(cookieRefresh)
	rotated, newRefresh, err := s.Sessions.Rotate(c.Request.Context(), tok, s.now())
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
	if s.AfterRotate != nil {
		s.AfterRotate()
	}
	u, err := auth.GetUserByID(c.Request.Context(), s.DB, rotated.UserID)
	// Senha trocada depois da rotação: o token novo já foi revogado.
	if errors.Is(err, auth.ErrUserNotFound) || (err == nil && u.SessionEpoch != rotated.SessionEpoch) {
		s.clearSessionCookies(c)
		abortWithError(c, errRefreshInvalid)
		return
	}
	if err != nil {
		abortWithError(c, err)
		return
	}
	u.SessionEpoch = rotated.SessionEpoch
	if err := s.issueSession(c, u, newRefresh); err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, s.userJSON(u))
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
	c.JSON(http.StatusOK, s.userJSON(currentUser(c)))
}
