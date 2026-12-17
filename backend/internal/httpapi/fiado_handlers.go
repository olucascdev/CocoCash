package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/fiado"
	"github.com/cococash/backend/internal/voice"
)

// registerFiado registra as rotas de fiado no grupo de cliente autenticado (com CSRF).
func (s *server) registerFiado(p *gin.RouterGroup) {
	active := s.requireActive()
	p.GET("/fiado", s.listFiado)
	p.GET("/fiado/:debtor_id", s.getDebtor)
	p.POST("/fiado/debtors", active, s.createDebtor)
	p.POST("/fiado/receipts", active, s.createReceipt)
	p.GET("/fiado/receipts/:operation_id", s.getReceipt)
	p.POST("/fiado/receipts/:id/cancel", active, s.cancelReceipt)
}

func (s *server) fiado() fiado.Service { return fiado.Service{DB: s.DB, Now: s.now} }

func (s *server) listFiado(c *gin.Context) {
	total, debtors, err := s.fiado().List(c.Request.Context(), userID(c))
	reply(c, http.StatusOK, gin.H{"total_cents": total, "debtors": debtors}, err)
}

func (s *server) getDebtor(c *gin.Context) {
	d, entries, err := s.fiado().Statement(c.Request.Context(), userID(c), c.Param("debtor_id"))
	reply(c, http.StatusOK, gin.H{"debtor": d, "entries": entries}, err)
}

type debtorRequest struct {
	Name string `json:"name"`
}

// createDebtor cadastra um cliente do fiado sem venda: 201 se criou, 200 se já existia.
func (s *server) createDebtor(c *gin.Context) {
	var req debtorRequest
	if err := bindJSON(c, &req); err != nil {
		abortWithError(c, err)
		return
	}
	d, created, err := s.fiado().Create(c.Request.Context(), userID(c), req.Name)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	reply(c, status, gin.H{"debtor": d, "created": created}, err)
}

type receiptRequest struct {
	OperationID string `json:"operation_id"`
	DebtorName  string `json:"debtor_name"`
	AmountCents *int64 `json:"amount_cents"`
	ReceivedAt  string `json:"received_at"`
}

// createReceipt é idempotente por operation_id: 201 na criação, 200 no reenvio. O reenvio
// é reconhecido antes de revalidar a data, para um envio tardio não virar erro.
func (s *server) createReceipt(c *gin.Context) {
	var req receiptRequest
	if err := bindJSON(c, &req); err != nil {
		abortWithError(c, err)
		return
	}
	opID, err := voice.ParseOperationID(req.OperationID)
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.Set(ctxKeyOpID, opID)
	ctx, uid, svc := c.Request.Context(), userID(c), s.fiado()
	existing, err := svc.Find(ctx, uid, opID)
	if err == nil {
		d, err := svc.Debtor(ctx, uid, existing.DebtorID)
		reply(c, http.StatusOK, gin.H{"receipt": existing, "debtor": d}, err)
		return
	}
	if !errors.Is(err, fiado.ErrNotFound) {
		abortWithError(c, err)
		return
	}
	if req.AmountCents == nil {
		abortWithError(c, errInvalidRequest)
		return
	}
	at, err := voice.ValidateSoldAt(req.ReceivedAt, s.now(), s.Config.SoldAtFutureTolerance, s.Config.SoldAtMaxAge)
	if err != nil {
		abortWithError(c, err)
		return
	}
	r, d, created, err := svc.Receive(ctx, fiado.NewReceipt{
		UserID: uid, OperationID: opID, DebtorName: req.DebtorName, AmountCents: *req.AmountCents, ReceivedAt: at,
	})
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	reply(c, status, gin.H{"receipt": r, "debtor": d}, err)
}

func (s *server) getReceipt(c *gin.Context) {
	opID, err := voice.ParseOperationID(c.Param("operation_id"))
	if err != nil {
		abortWithError(c, errNotFound)
		return
	}
	r, err := s.fiado().Find(c.Request.Context(), userID(c), opID)
	reply(c, http.StatusOK, gin.H{"receipt": r}, err)
}

func (s *server) cancelReceipt(c *gin.Context) {
	r, d, err := s.fiado().Cancel(c.Request.Context(), userID(c), c.Param("id"))
	reply(c, http.StatusOK, gin.H{"receipt": r, "debtor": d}, err)
}
