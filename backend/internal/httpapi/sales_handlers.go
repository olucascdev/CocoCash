package httpapi

import (
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/reports"
	"github.com/cococash/backend/internal/sales"
)

func ts(t time.Time) string { return database.FormatTime(t) }

func tsPtr(t *time.Time) any {
	if t == nil {
		return nil
	}
	return ts(*t)
}

func strPtr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func saleJSON(s sales.Sale) gin.H {
	return gin.H{
		"id": s.ID, "amount_cents": s.AmountCents, "source": s.Source, "status": s.Status,
		"sold_at": ts(s.SoldAt), "transcription": strPtr(s.Transcription),
		"created_at": ts(s.CreatedAt), "updated_at": ts(s.UpdatedAt), "canceled_at": tsPtr(s.CanceledAt),
	}
}

func salesJSON(list []sales.Sale) []gin.H {
	out := make([]gin.H, 0, len(list))
	for _, s := range list {
		out = append(out, saleJSON(s))
	}
	return out
}

// localDayStart devolve o início UTC do dia local YYYY-MM-DD.
func (s *server) localDay(date string) (time.Time, time.Time, error) {
	start, end, err := reports.PeriodRange("day", date, s.Config.Timezone)
	if err != nil {
		return time.Time{}, time.Time{}, errInvalidDate
	}
	return start, end, nil
}

func (s *server) listSales(c *gin.Context) {
	f := sales.ListFilter{Status: c.Query("status"), Cursor: c.Query("cursor")}
	if v := c.Query("from"); v != "" {
		start, _, err := s.localDay(v)
		if err != nil {
			abortWithError(c, err)
			return
		}
		f.From = &start
	}
	if v := c.Query("to"); v != "" {
		_, end, err := s.localDay(v)
		if err != nil {
			abortWithError(c, err)
			return
		}
		f.To = &end
	}
	if f.From != nil && f.To != nil && !f.From.Before(*f.To) {
		abortWithError(c, errInvalidDate)
		return
	}
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > sales.MaxPageSize {
			abortWithError(c, errInvalidRequest)
			return
		}
		f.Limit = n
	}
	page, err := s.Sales.List(c.Request.Context(), userID(c), f)
	if err != nil {
		abortWithError(c, err)
		return
	}
	var next any
	if page.NextCursor != "" {
		next = page.NextCursor
	}
	c.JSON(http.StatusOK, gin.H{"items": salesJSON(page.Sales), "next_cursor": next})
}

func (s *server) getSale(c *gin.Context) {
	sale, err := s.Sales.Get(c.Request.Context(), userID(c), c.Param("id"))
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sale": saleJSON(sale)})
}

type amountRequest struct {
	AmountCents *int64 `json:"amount_cents"`
}

func readAmount(c *gin.Context) (int64, error) {
	var req amountRequest
	if err := bindJSON(c, &req); err != nil {
		return 0, err
	}
	if req.AmountCents == nil {
		return 0, errInvalidRequest
	}
	return *req.AmountCents, nil
}

func (s *server) patchSale(c *gin.Context) {
	cents, err := readAmount(c)
	if err != nil {
		abortWithError(c, err)
		return
	}
	sale, err := s.Sales.UpdateAmount(c.Request.Context(), userID(c), c.Param("id"), cents)
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sale": saleJSON(sale)})
}

func (s *server) cancelSale(c *gin.Context) {
	sale, err := s.Sales.Cancel(c.Request.Context(), userID(c), c.Param("id"))
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sale": saleJSON(sale)})
}
