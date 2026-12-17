// Package billing concentra as regras de cobrança: bloqueio, vencimento e pagamentos.
package billing

import "time"

// Motivos de bloqueio expostos pela API.
const (
	ReasonManual  = "manual"
	ReasonOverdue = "overdue"
)

const dateLayout = "2006-01-02"

// Account é o estado de cobrança gravado no usuário.
type Account struct {
	Blocked bool   // blocked_at preenchido
	Exempt  bool   // isento: vencimento não bloqueia
	DueDate string // YYYY-MM-DD no fuso do negócio; "" = sem vencimento
}

// Today devolve a data corrente no fuso do negócio.
func Today(now time.Time, loc *time.Location) string { return now.In(loc).Format(dateLayout) }

// Reason devolve o motivo do bloqueio, ou "" se a conta está liberada.
func (a Account) Reason(today string) string {
	switch {
	case a.Blocked:
		return ReasonManual
	case !a.Exempt && a.DueDate != "" && today > a.DueDate:
		return ReasonOverdue
	}
	return ""
}
