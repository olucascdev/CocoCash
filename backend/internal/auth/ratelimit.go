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

// Attempt reserva uma tentativa antes da verificação da senha, para que requisições
// simultâneas não passem do limite. Bloqueada, devolve o tempo de espera e não conta.
func (l *LoginLimiter) Attempt(ip, login string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweep(now)
	pair, byIP := l.get("p|"+ip+"|"+login, now), l.get("i|"+ip, now)
	if pair.count >= l.maxPair {
		return false, pair.start.Add(l.window).Sub(now)
	}
	if byIP.count >= l.maxIP {
		return false, byIP.start.Add(l.window).Sub(now)
	}
	pair.count++
	byIP.count++
	return true, 0
}

// Refund devolve a reserva de uma tentativa que não chegou a falhar.
func (l *LoginLimiter) Refund(ip, login string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, k := range []string{"p|" + ip + "|" + login, "i|" + ip} {
		if e, ok := l.entries[k]; ok && e.count > 0 {
			e.count--
		}
	}
}

// Success devolve a tentativa e zera o contador do par (IP, login).
func (l *LoginLimiter) Success(ip, login string) {
	l.Refund(ip, login)
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, "p|"+ip+"|"+login)
}
