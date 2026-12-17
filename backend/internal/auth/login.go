package auth

import (
	"context"
	"errors"
	"strings"
	"time"
)

// ErrBusy: já há o máximo de verificações de senha em andamento.
var ErrBusy = errors.New("muitas verificações de senha em andamento")

// Cada verificação Argon2id usa 64 MiB: o limite protege a memória da VPS.
const maxVerifications = 2

var (
	verifySlots = make(chan struct{}, maxVerifications)
	verifyWait  = 2 * time.Second
)

func acquireVerify(ctx context.Context) (func(), error) {
	t := time.NewTimer(verifyWait)
	defer t.Stop()
	select {
	case verifySlots <- struct{}{}:
		return func() { <-verifySlots }, nil
	case <-t.C:
		return nil, ErrBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// NormalizeLogin aceita e-mail (com "@") ou telefone brasileiro (sem "@"). O telefone vira
// só dígitos, sem o 55 do país, com 10 ou 11 dígitos.
func NormalizeLogin(login string) (string, error) {
	if strings.Contains(login, "@") {
		return NormalizeEmail(login)
	}
	var b strings.Builder
	for _, r := range strings.TrimSpace(login) {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case !strings.ContainsRune(" ()-.+", r):
			return "", ErrInvalidEmail
		}
	}
	d := b.String()
	if (len(d) == 12 || len(d) == 13) && strings.HasPrefix(d, "55") {
		d = d[2:]
	}
	if len(d) != 10 && len(d) != 11 {
		return "", ErrInvalidEmail
	}
	return d, nil
}
