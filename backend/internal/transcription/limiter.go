package transcription

import (
	"context"
	"sync"
	"time"
)

type Limiter struct {
	slots   chan struct{}
	maxWait time.Duration
	mu      sync.Mutex
	active  int
	waiting int
	users   map[string]*userSlot
}

type userSlot struct {
	slot chan struct{}
	refs int
}

const maxQueued = 2

func NewLimiter(maxConcurrent int, maxWait time.Duration) *Limiter {
	if maxConcurrent < 1 {
		maxConcurrent = 1
	}
	return &Limiter{slots: make(chan struct{}, maxConcurrent), maxWait: maxWait, users: make(map[string]*userSlot)}
}

func (l *Limiter) Acquire(ctx context.Context) (release func(), err error) {
	l.mu.Lock()
	if l.active < cap(l.slots) {
		l.active++
		l.mu.Unlock()
		l.slots <- struct{}{}
		return l.release(), nil
	}
	{
		if l.waiting >= maxQueued || l.maxWait <= 0 {
			l.mu.Unlock()
			return nil, ErrBusy
		}
		l.waiting++
	}
	l.mu.Unlock()
	timer := time.NewTimer(l.maxWait)
	defer timer.Stop()
	select {
	case l.slots <- struct{}{}:
		l.mu.Lock()
		l.waiting--
		l.active++
		l.mu.Unlock()
		return l.release(), nil
	case <-timer.C:
		l.mu.Lock()
		l.waiting--
		l.mu.Unlock()
		return nil, ErrBusy
	case <-ctx.Done():
		l.mu.Lock()
		l.waiting--
		l.mu.Unlock()
		return nil, ctx.Err()
	}
}

// AcquireUser admits at most one in-flight upload per user and two waiting
// uploads. The global limit is acquired only after the user slot is available.
func (l *Limiter) AcquireUser(ctx context.Context, userID string) (func(), error) {
	l.mu.Lock()
	u := l.users[userID]
	if u == nil {
		u = &userSlot{slot: make(chan struct{}, 1)}
		l.users[userID] = u
	}
	if u.refs >= maxQueued+1 || (u.refs > 0 && l.maxWait <= 0) {
		l.mu.Unlock()
		return nil, ErrBusy
	}
	u.refs++
	l.mu.Unlock()
	acquired := false
	defer func() {
		l.mu.Lock()
		if !acquired {
			u.refs--
			if u.refs == 0 {
				delete(l.users, userID)
			}
		}
		l.mu.Unlock()
	}()
	if l.maxWait <= 0 {
		select {
		case u.slot <- struct{}{}:
			acquired = true
		default:
			return nil, ErrBusy
		}
	} else {
		timer := time.NewTimer(l.maxWait)
		defer timer.Stop()
		select {
		case u.slot <- struct{}{}:
			acquired = true
		case <-timer.C:
			return nil, ErrBusy
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	globalRelease, err := l.Acquire(ctx)
	if err != nil {
		l.releaseUser(userID, u)()
		return nil, err
	}
	var once sync.Once
	return func() { once.Do(func() { globalRelease(); l.releaseUser(userID, u)() }) }, nil
}

func (l *Limiter) releaseUser(userID string, u *userSlot) func() {
	return func() {
		<-u.slot
		l.mu.Lock()
		u.refs--
		if u.refs == 0 {
			delete(l.users, userID)
		}
		l.mu.Unlock()
	}
}

func (l *Limiter) release() func() {
	var once sync.Once
	return func() { once.Do(func() { <-l.slots; l.mu.Lock(); l.active--; l.mu.Unlock() }) }
}
