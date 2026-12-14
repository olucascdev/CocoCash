package auth

import (
	"sync"
	"time"
)

// LoginLimiter limita tentativas de login falhas em memória (processo único, spec §3.1).
// Dois contadores de janela fixa: por (IP, e-mail) e por IP. Sucesso zera o contador do par.
type LoginLimiter struct {
	mu        sync.Mutex
	window    time.Duration
	maxPair   int
	maxIP     int
	entries   map[string]*limitEntry
	lastSweep time.Time
}

type limitEntry struct {
	count int
	start time.Time
}

// NewLoginLimiter: padrão recomendado 5 falhas por (IP,e-mail) e 30 por IP a cada 15 min.
func NewLoginLimiter(window time.Duration, maxPair, maxIP int) *LoginLimiter {
	return &LoginLimiter{window: window, maxPair: maxPair, maxIP: maxIP, entries: map[string]*limitEntry{}}
}

func (l *LoginLimiter) get(key string, now time.Time) *limitEntry {
	e, ok := l.entries[key]
	if !ok || now.Sub(e.start) >= l.window {
		e = &limitEntry{start: now}
		l.entries[key] = e
	}
	return e
}

func (l *LoginLimiter) sweep(now time.Time) {
	if now.Sub(l.lastSweep) < l.window {
		return
	}
	for k, e := range l.entries {
		if now.Sub(e.start) >= l.window {
			delete(l.entries, k)
		}
	}
	l.lastSweep = now
}

// Allow informa se uma tentativa é permitida; quando bloqueada, devolve o tempo de espera.
func (l *LoginLimiter) Allow(ip, email string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweep(now)
	for _, c := range []struct {
		key string
		max int
	}{{"p|" + ip + "|" + email, l.maxPair}, {"i|" + ip, l.maxIP}} {
		e := l.get(c.key, now)
		if e.count >= c.max {
			return false, e.start.Add(l.window).Sub(now)
		}
	}
	return true, 0
}

// Fail registra uma tentativa falha.
func (l *LoginLimiter) Fail(ip, email string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.get("p|"+ip+"|"+email, now).count++
	l.get("i|"+ip, now).count++
}

// Success zera o contador do par (IP, e-mail).
func (l *LoginLimiter) Success(ip, email string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, "p|"+ip+"|"+email)
}
