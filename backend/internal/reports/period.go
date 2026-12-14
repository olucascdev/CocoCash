package reports

import (
	"fmt"
	"time"
)

// PeriodRange returns a half-open UTC range for a local calendar period.
// anchor must be a calendar date in YYYY-MM-DD form.
func PeriodRange(period, anchor string, loc *time.Location) (startUTC, endUTC time.Time, err error) {
	if loc == nil {
		return time.Time{}, time.Time{}, fmt.Errorf("location is required")
	}
	d, err := time.Parse("2006-01-02", anchor)
	if err != nil || d.Format("2006-01-02") != anchor {
		return time.Time{}, time.Time{}, fmt.Errorf("invalid anchor date %q", anchor)
	}
	y, m, day := d.Date()
	start := time.Date(y, m, day, 0, 0, 0, 0, loc)
	var end time.Time
	switch period {
	case "day":
		end = start.AddDate(0, 0, 1)
	case "week":
		start = start.AddDate(0, 0, -(int(start.Weekday())+6)%7)
		end = start.AddDate(0, 0, 7)
	case "month":
		start = time.Date(y, m, 1, 0, 0, 0, 0, loc)
		end = start.AddDate(0, 1, 0)
	default:
		return time.Time{}, time.Time{}, fmt.Errorf("invalid period %q", period)
	}
	return start.UTC(), end.UTC(), nil
}
