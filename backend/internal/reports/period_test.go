package reports

import (
	"testing"
	"time"
)

func TestPeriodRange(t *testing.T) {
	loc, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct{ period, anchor, start, end string }{
		{"day", "2026-12-31", "2026-12-31 00:00", "2027-01-01 00:00"},
		{"week", "2027-01-01", "2026-12-28 00:00", "2027-01-04 00:00"},
		{"month", "2026-12-31", "2026-12-01 00:00", "2027-01-01 00:00"},
		{"month", "2024-02-29", "2024-02-01 00:00", "2024-03-01 00:00"},
	}
	for _, tc := range tests {
		t.Run(tc.period+tc.anchor, func(t *testing.T) {
			start, end, err := PeriodRange(tc.period, tc.anchor, loc)
			if err != nil {
				t.Fatal(err)
			}
			if start.In(loc).Format("2006-01-02 15:04") != tc.start || end.In(loc).Format("2006-01-02 15:04") != tc.end {
				t.Fatalf("got %s to %s", start.In(loc), end.In(loc))
			}
			if start.Location() != time.UTC || end.Location() != time.UTC {
				t.Fatal("range is not UTC")
			}
		})
	}
	for _, tc := range []struct{ period, anchor string }{{"year", "2026-01-01"}, {"day", "2026-02-30"}, {"day", "2026-1-1"}} {
		if _, _, err := PeriodRange(tc.period, tc.anchor, loc); err == nil {
			t.Errorf("expected error for %s %s", tc.period, tc.anchor)
		}
	}
}

func TestAggregate(t *testing.T) {
	loc, _ := time.LoadLocation("America/Sao_Paulo")
	start, end, _ := PeriodRange("day", "2026-12-31", loc)
	local := func(day string) time.Time {
		v, err := time.ParseInLocation("2006-01-02 15:04", day, loc)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	sales := []SalePoint{
		{100, local("2026-12-30 23:59")},
		{100, local("2026-12-31 00:00")},
		{101, local("2026-12-31 23:59")},
		{100, local("2027-01-01 00:00")},
	}
	r := Aggregate("day", start, end, loc, sales)
	if r.TotalCents != 201 || r.SalesCount != 2 || r.AverageTicketCents != 101 || len(r.Series) != 24 || r.Series[0].TotalCents != 100 || r.Series[23].TotalCents != 101 {
		t.Fatalf("unexpected report: %+v", r)
	}
	if empty := Aggregate("day", start, end, loc, nil); empty.TotalCents != 0 || empty.SalesCount != 0 || empty.AverageTicketCents != 0 || len(empty.Series) != 24 {
		t.Fatalf("unexpected empty report: %+v", empty)
	}
	for _, tc := range []struct {
		period, anchor string
		buckets        int
	}{{"week", "2027-01-01", 7}, {"month", "2024-02-29", 29}} {
		a, b, _ := PeriodRange(tc.period, tc.anchor, loc)
		got := Aggregate(tc.period, a, b, loc, []SalePoint{{200, a}, {300, b.Add(-time.Nanosecond)}, {400, b}})
		if len(got.Series) != tc.buckets || got.TotalCents != 500 || got.SalesCount != 2 || got.AverageTicketCents != 250 {
			t.Errorf("%s: %+v", tc.period, got)
		}
	}
}
