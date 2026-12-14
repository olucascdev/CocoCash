package transcription

import (
	"context"
	"sync"
	"time"
)

type Limiter struct {
	slots   chan struct{}
	maxWait time.Duration
}

func NewLimiter(maxConcurrent int, maxWait time.Duration) *Limiter {
	if maxConcurrent < 1 {
		maxConcurrent = 1
	}
	return &Limiter{slots: make(chan struct{}, maxConcurrent), maxWait: maxWait}
}

func (l *Limiter) Acquire(ctx context.Context) (release func(), err error) {
	if l.maxWait <= 0 {
		select {
		case l.slots <- struct{}{}:
			return l.release(), nil
		default:
			return nil, ErrBusy
		}
	}
	timer := time.NewTimer(l.maxWait)
	defer timer.Stop()
	select {
	case l.slots <- struct{}{}:
		return l.release(), nil
	case <-timer.C:
		return nil, ErrBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (l *Limiter) release() func() {
	var once sync.Once
	return func() { once.Do(func() { <-l.slots }) }
}
