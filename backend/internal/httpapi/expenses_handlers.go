package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/expenses"
	"github.com/cococash/backend/internal/reports"
	"github.com/cococash/backend/internal/voice"
)

// registerExpenses registra as rotas de despesas no grupo de cliente autenticado (com CSRF).
func (s *server) registerExpenses(p *gin.RouterGroup) {
	active := s.requireActive()
	p.GET("/expenses", s.listExpenses)
	p.POST("/expenses", active, s.createExpense)
	p.GET("/expenses/operation/:operation_id", s.getExpenseByOperation)
	p.PATCH("/expenses/:id", active, s.updateExpense)
	p.POST("/expenses/:id/cancel", active, s.cancelExpense)
	p.PUT("/coconuts/count", active, s.putCoconutCount)
}

func (s *server) expenses() expenses.Service {
	return expenses.Service{DB: s.DB, Now: s.now, Loc: s.Config.Timezone, MaxCents: s.Config.MaxSaleCents,
		FutureTolerance: s.Config.SoldAtFutureTolerance, MaxAge: s.Config.SoldAtMaxAge}
}

// localDates converte o intervalo UTC de um período nas datas locais [from, to).
func (s *server) localDates(start, end time.Time) (from, to string) {
	loc := s.Config.Timezone
	return start.In(loc).Format(dateLayout), end.In(loc).Format(dateLayout)
}

func (s *server) coconuts(ctx context.Context, uid, from, to string) (*expenses.Coconuts, error) {
	return s.expenses().Coconuts(ctx, uid, from, to, func(from, to string) (int64, error) {
		start, _, err := reports.PeriodRange("day", from, s.Config.Timezone)
		if err != nil {
			return 0, err
		}
		end, _, err := reports.PeriodRange("day", to, s.Config.Timezone)
		if err != nil {
			return 0, err
		}
		points, err := s.Sales.CompletedBetween(ctx, uid, start, end)
		var total int64
		for _, p := range points {
			total += p.AmountCents
		}
		return total, err
	})
}

// listExpenses: GET /expenses?period=day|week|month&date=YYYY-MM-DD.
func (s *server) listExpenses(c *gin.Context) {
	period := c.DefaultQuery("period", "day")
	if period != "day" && period != "week" && period != "month" {
		abortWithError(c, errInvalidPeriod)
		return
	}
	date := c.DefaultQuery("date", s.now().In(s.Config.Timezone).Format(dateLayout))
	start, end, err := reports.PeriodRange(period, date, s.Config.Timezone)
	if err != nil {
		abortWithError(c, errInvalidDate)
		return
	}
	from, to := s.localDates(start, end)
	ctx, uid, svc := c.Request.Context(), userID(c), s.expenses()
	items, err := svc.List(ctx, uid, from, to)
	if err != nil {
		abortWithError(c, err)
		return
	}
	total, by, err := svc.Totals(ctx, uid, from, to)
	if err != nil {
		abortWithError(c, err)
		return
	}
	last, err := svc.LastCount(ctx, uid)
	reply(c, http.StatusOK, gin.H{"period": period, "date": date, "start_local": from, "end_local": to,
		"total_cents": total, "by_category": by, "items": items, "last_count": last}, err)
}

type expenseRequest struct {
	OperationID string `json:"operation_id"`
	Category    string `json:"category"`
	AmountCents int64  `json:"amount_cents"`
	Quantity    *int64 `json:"quantity"`
	Note        string `json:"note"`
	SpentOn     string `json:"spent_on"`
}

func (r expenseRequest) input() expenses.Input {
	return expenses.Input{Category: r.Category, AmountCents: r.AmountCents, Quantity: r.Quantity, Note: r.Note, SpentOn: r.SpentOn}
}

// createExpense é idempotente por operation_id: 201 na criação, 200 no reenvio.
func (s *server) createExpense(c *gin.Context) {
	var req expenseRequest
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
	e, created, err := s.expenses().Create(c.Request.Context(), userID(c), opID, req.input())
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	reply(c, status, gin.H{"expense": e}, err)
}

func (s *server) getExpenseByOperation(c *gin.Context) {
	opID, err := voice.ParseOperationID(c.Param("operation_id"))
	if err != nil {
		abortWithError(c, errNotFound)
		return
	}
	e, err := s.expenses().Find(c.Request.Context(), userID(c), opID)
	reply(c, http.StatusOK, gin.H{"expense": e}, err)
}

func (s *server) updateExpense(c *gin.Context) {
	var req expenseRequest
	if err := bindJSON(c, &req); err != nil {
		abortWithError(c, err)
		return
	}
	e, err := s.expenses().Update(c.Request.Context(), userID(c), c.Param("id"), req.input())
	reply(c, http.StatusOK, gin.H{"expense": e}, err)
}

func (s *server) cancelExpense(c *gin.Context) {
	e, err := s.expenses().Cancel(c.Request.Context(), userID(c), c.Param("id"))
	reply(c, http.StatusOK, gin.H{"expense": e}, err)
}

type coconutCountRequest struct {
	Date      string `json:"date"`
	Remaining *int64 `json:"remaining"`
}

func (s *server) putCoconutCount(c *gin.Context) {
	var req coconutCountRequest
	if err := bindJSON(c, &req); err != nil {
		abortWithError(c, err)
		return
	}
	if req.Remaining == nil {
		abortWithError(c, errInvalidRequest)
		return
	}
	count := expenses.Count{Date: req.Date, Remaining: *req.Remaining}
	err := s.expenses().SetCount(c.Request.Context(), userID(c), count)
	reply(c, http.StatusOK, gin.H{"count": count}, err)
}
