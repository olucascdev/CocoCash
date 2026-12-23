package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/reports"
	"github.com/cococash/backend/internal/sales"
)

const dateLayout = "2006-01-02"

func (s *server) computeReport(ctx context.Context, uid, period, date string) (time.Time, time.Time, reports.Report, error) {
	switch period {
	case "day", "week", "month":
	default:
		return time.Time{}, time.Time{}, reports.Report{}, errInvalidPeriod
	}
	start, end, err := reports.PeriodRange(period, date, s.Config.Timezone)
	if err != nil {
		return time.Time{}, time.Time{}, reports.Report{}, errInvalidDate
	}
	pts, err := s.Sales.CompletedBetween(ctx, uid, start, end)
	if err != nil {
		return time.Time{}, time.Time{}, reports.Report{}, err
	}
	sp := make([]reports.SalePoint, len(pts))
	for i, p := range pts {
		sp[i] = reports.SalePoint{AmountCents: p.AmountCents, SoldAt: p.SoldAt}
	}
	return start, end, reports.Aggregate(period, start, end, s.Config.Timezone, sp), nil
}

func (s *server) report(c *gin.Context) {
	loc := s.Config.Timezone
	period := c.DefaultQuery("period", "day")
	date := c.DefaultQuery("date", s.now().In(loc).Format(dateLayout))
	start, end, rep, err := s.computeReport(c.Request.Context(), userID(c), period, date)
	if err != nil {
		abortWithError(c, err)
		return
	}
	series := make([]gin.H, 0, len(rep.Series))
	for _, b := range rep.Series {
		local := b.Start.In(loc)
		label := local.Format(dateLayout)
		if period == "day" {
			label = fmt.Sprintf("%02d", local.Hour())
		}
		series = append(series, gin.H{"start": ts(b.Start), "label": label, "total_cents": b.TotalCents, "sales_count": b.SalesCount})
	}
	receivable, err := s.fiado().Receivable(c.Request.Context(), userID(c))
	if err != nil {
		abortWithError(c, err)
		return
	}
	ctx, uid := c.Request.Context(), userID(c)
	from, to := s.localDates(start, end)
	spent, byCategory, err := s.expenses().Totals(ctx, uid, from, to)
	if err != nil {
		abortWithError(c, err)
		return
	}
	coconuts, err := s.coconuts(ctx, uid, from, to)
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"receivable_cents": receivable,
		"expenses_cents":   spent, "net_cents": rep.TotalCents - spent,
		"expenses_by_category": byCategory, "coconuts": coconuts,
		"period": period, "date": date, "timezone": loc.String(),
		"start": ts(start), "end": ts(end),
		"start_local": from, "end_local": to,
		"total_cents": rep.TotalCents, "sales_count": rep.SalesCount, "average_ticket_cents": rep.AverageTicketCents,
		"series": series,
	})
}

func (s *server) summary(c *gin.Context) {
	ctx := c.Request.Context()
	uid := userID(c)
	loc := s.Config.Timezone
	now := s.now() // mesmo instante para os três períodos
	today := now.In(loc).Format(dateLayout)
	out := gin.H{"generated_at": ts(now), "timezone": loc.String(), "today": today}
	for _, period := range []string{"day", "week", "month"} {
		start, end, rep, err := s.computeReport(ctx, uid, period, today)
		if err != nil {
			abortWithError(c, err)
			return
		}
		from, to := s.localDates(start, end)
		spent, _, err := s.expenses().Totals(ctx, uid, from, to)
		if err != nil {
			abortWithError(c, err)
			return
		}
		out[period] = gin.H{"expenses_cents": spent, "net_cents": rep.TotalCents - spent,
			"start": ts(start), "end": ts(end), "total_cents": rep.TotalCents,
			"sales_count": rep.SalesCount, "average_ticket_cents": rep.AverageTicketCents}
	}
	recent, err := s.Sales.List(ctx, uid, sales.ListFilter{Limit: 10})
	if err != nil {
		abortWithError(c, err)
		return
	}
	pending, err := s.Voice.CountPendingReviews(ctx, uid)
	if err != nil {
		abortWithError(c, err)
		return
	}
	receivable, err := s.fiado().Receivable(ctx, uid)
	if err != nil {
		abortWithError(c, err)
		return
	}
	out["receivable_cents"] = receivable
	out["recent_sales"] = salesJSON(recent.Sales)
	out["pending_reviews_count"] = pending
	c.JSON(http.StatusOK, out)
}
