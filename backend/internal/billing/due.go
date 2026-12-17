package billing

import "time"

// schedule é o vencimento corrente e o dia âncora que ele preserva entre meses curtos.
type schedule struct {
	due    string // "" = sem vencimento
	anchor int
}

func newSchedule(base string) schedule {
	if d, err := time.Parse(dateLayout, base); err == nil {
		return schedule{due: base, anchor: d.Day()}
	}
	return schedule{}
}

// pay aplica um pagamento: em dia (paidAt <= vencimento) soma a partir do vencimento;
// atrasado, ou sem vencimento, soma a partir da data do pagamento, que vira a nova âncora.
func (s schedule) pay(paidAt string, months int) (schedule, error) {
	from := s.due
	if from == "" || paidAt > from {
		p, err := time.Parse(dateLayout, paidAt)
		if err != nil {
			return s, ErrInvalidDate
		}
		from, s.anchor = paidAt, p.Day()
	}
	d, err := time.Parse(dateLayout, from)
	if err != nil {
		return s, ErrInvalidDate
	}
	s.due = addMonths(d, months, s.anchor)
	return s, nil
}

// addMonths avança meses mantendo o dia âncora, limitado ao último dia do mês destino.
func addMonths(d time.Time, months, anchor int) string {
	first := time.Date(d.Year(), d.Month()+time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	return first.AddDate(0, 0, min(anchor, last)-1).Format(dateLayout)
}

// ValidDate informa se s é uma data YYYY-MM-DD existente.
func ValidDate(s string) bool {
	_, err := time.Parse(dateLayout, s)
	return err == nil
}

// DaysUntil devolve os dias de today até date (negativo = passou).
func DaysUntil(today, date string) (int, bool) {
	a, errA := time.Parse(dateLayout, today)
	b, errB := time.Parse(dateLayout, date)
	if errA != nil || errB != nil {
		return 0, false
	}
	return int(b.Sub(a).Hours() / 24), true
}
