package httpapi

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/admin"
	"github.com/cococash/backend/internal/billing"
)

func (s *server) registerAdmin(g *gin.RouterGroup) {
	g.GET("/overview", s.adminOverview)
	g.GET("/clients", s.adminListClients)
	g.POST("/clients", s.adminCreateClient)
	g.GET("/clients/:id", s.adminGetClient)
	g.PATCH("/clients/:id", s.adminUpdateClient)
	g.POST("/clients/:id/block", s.adminSetBlocked(true))
	g.POST("/clients/:id/unblock", s.adminSetBlocked(false))
	g.POST("/clients/:id/password", s.adminResetPassword)
	g.POST("/clients/:id/payments", s.adminAddPayment)
	g.POST("/payments/:id/cancel", s.adminCancelPayment)
	g.GET("/due-preview", s.adminDuePreview)
}

func (s *server) admin() admin.Service {
	return admin.Service{DB: s.DB, Now: s.now, Loc: s.Config.Timezone}
}

func reply(c *gin.Context, status int, body any, err error) {
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(status, body)
}

func (s *server) adminOverview(c *gin.Context) {
	o, err := s.admin().Overview(c.Request.Context())
	reply(c, http.StatusOK, o, err)
}

func (s *server) adminListClients(c *gin.Context) {
	list, err := s.admin().List(c.Request.Context())
	reply(c, http.StatusOK, gin.H{"items": list}, err)
}

func (s *server) adminCreateClient(c *gin.Context) {
	var in admin.NewClient
	if err := bindJSON(c, &in); err != nil {
		abortWithError(c, err)
		return
	}
	client, password, err := s.admin().Create(c.Request.Context(), in)
	reply(c, http.StatusCreated, gin.H{"client": client, "password": password}, err)
}

func (s *server) adminGetClient(c *gin.Context) {
	svc := s.admin()
	client, err := svc.Get(c.Request.Context(), c.Param("id"))
	if err != nil {
		abortWithError(c, err)
		return
	}
	payments, err := svc.Payments(c.Request.Context(), client.ID)
	reply(c, http.StatusOK, gin.H{"client": client, "payments": payments}, err)
}

func (s *server) adminUpdateClient(c *gin.Context) {
	var p admin.Patch
	if err := bindJSON(c, &p); err != nil {
		abortWithError(c, err)
		return
	}
	client, err := s.admin().Update(c.Request.Context(), c.Param("id"), p)
	reply(c, http.StatusOK, gin.H{"client": client}, err)
}

func (s *server) adminSetBlocked(blocked bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		client, err := s.admin().SetBlocked(c.Request.Context(), c.Param("id"), blocked)
		reply(c, http.StatusOK, gin.H{"client": client}, err)
	}
}

func (s *server) adminResetPassword(c *gin.Context) {
	password, err := s.admin().ResetPassword(c.Request.Context(), c.Param("id"))
	reply(c, http.StatusOK, gin.H{"password": password}, err)
}

func (s *server) adminAddPayment(c *gin.Context) {
	var in billing.NewPayment
	if err := bindJSON(c, &in); err != nil {
		abortWithError(c, err)
		return
	}
	payment, client, created, err := s.admin().AddPayment(c.Request.Context(), c.Param("id"), in)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	reply(c, status, gin.H{"payment": payment, "client": client}, err)
}

func (s *server) adminCancelPayment(c *gin.Context) {
	payment, client, err := s.admin().CancelPayment(c.Request.Context(), c.Param("id"))
	reply(c, http.StatusOK, gin.H{"payment": payment, "client": client}, err)
}

func (s *server) adminDuePreview(c *gin.Context) {
	months, err := strconv.Atoi(c.Query("months"))
	if err != nil {
		abortWithError(c, errInvalidRequest)
		return
	}
	due, err := s.admin().Preview(c.Request.Context(), c.Query("client_id"), c.Query("due_date"), months, c.Query("paid_at"))
	reply(c, http.StatusOK, gin.H{"due_date": due}, err)
}
