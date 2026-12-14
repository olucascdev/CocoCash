package reports

import "time"

type SalePoint struct {
	AmountCents int64
	SoldAt      time.Time
}

type Bucket struct {
	Start      time.Time // local bucket boundary
	TotalCents int64
	SalesCount int64
}

type Report struct {
	TotalCents         int64
	SalesCount         int64
	AverageTicketCents int64
	Series             []Bucket
}

// Aggregate sums only sales inside [startUTC,endUTC). Caller supplies completed sales.
func Aggregate(period string, startUTC, endUTC time.Time, loc *time.Location, sales []SalePoint) Report {
	if loc == nil {
		loc = time.UTC
	}
	start := startUTC.In(loc)
	count := 0
	switch period {
	case "day":
		count = 24
	case "week":
		count = 7
	case "month":
		count = start.AddDate(0, 1, 0).AddDate(0, 0, -1).Day()
	default:
		return Report{}
	}
	r := Report{Series: make([]Bucket, count)}
	for i := range r.Series {
		switch period {
		case "day":
			r.Series[i].Start = time.Date(start.Year(), start.Month(), start.Day(), i, 0, 0, 0, loc)
		default:
			r.Series[i].Start = start.AddDate(0, 0, i)
		}
	}
	for _, s := range sales {
		if s.SoldAt.Before(startUTC) || !s.SoldAt.Before(endUTC) {
			continue
		}
		local := s.SoldAt.In(loc)
		index := 0
		if period == "day" {
			index = local.Hour()
		} else {
			a := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.UTC)
			b := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
			index = int(b.Sub(a).Hours() / 24)
		}
		if index < 0 || index >= count {
			continue
		}
		r.TotalCents += s.AmountCents
		r.SalesCount++
		r.Series[index].TotalCents += s.AmountCents
		r.Series[index].SalesCount++
	}
	if r.SalesCount > 0 {
		r.AverageTicketCents = (r.TotalCents + r.SalesCount/2) / r.SalesCount
	}
	return r
}
