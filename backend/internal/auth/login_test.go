package auth

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestNormalizeLogin(t *testing.T) {
	for in, want := range map[string]string{
		" A@B.com ": "a@b.com", "(11) 99999-8888": "11999998888", "+55 11 99999-8888": "11999998888",
		"551133334444": "1133334444", "55999998888": "55999998888", // DDD 55 não é o código do país
		"123456789": "", "119999988887": "", "vendedor": "", "11abc999998888": "",
	} {
		got, err := NormalizeLogin(in)
		if got != want || (want == "") != (err != nil) {
			t.Errorf("%q: %q %v", in, got, err)
		}
	}
}

func TestAdminPhoneAndSetPassword(t *testing.T) {
	ctx, db, now := context.Background(), testDB(t), time.Now()
	if _, err := CreateAdmin(ctx, db, "dono@example.com", "Dono", "senha-forte-123", now); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateAdmin(ctx, db, "outro@example.com", "Outro", "senha-forte-123", now); !errors.Is(err, ErrAdminExists) {
		t.Fatalf("segundo admin: %v", err)
	}
	if _, err := CreateUser(ctx, db, "+55 (11) 99999-8888", "Zé", "senha-forte-123", now); err != nil {
		t.Fatal(err)
	}
	u, err := Authenticate(ctx, db, "11999998888", "senha-forte-123")
	if err != nil || u.Role != RoleClient {
		t.Fatalf("login por telefone: %v %q", err, u.Role)
	}
	s := Sessions{DB: db, TTL: time.Hour}
	old, err := s.CreateForLogin(ctx, u, now)
	if err != nil {
		t.Fatal(err)
	}
	if err := SetPassword(ctx, db, "11 99999-8888", "nova-senha-456", now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Rotate(ctx, old, now); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatalf("refresh sobreviveu à troca: %v", err)
	}
	if got, _ := GetUserByID(ctx, db, u.ID); got.SessionEpoch != u.SessionEpoch+1 {
		t.Fatalf("época: %d", got.SessionEpoch)
	}
	// Login conferido com a senha antiga não abre sessão depois da troca.
	if _, err := s.CreateForLogin(ctx, u, now); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("sessão com usuário desatualizado: %v", err)
	}
}

func TestVerificationLimit(t *testing.T) {
	db := testDB(t)
	old := verifyWait
	verifyWait = 20 * time.Millisecond
	defer func() { verifyWait = old }()
	var releases []func()
	for range maxVerifications {
		r, err := acquireVerify(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, r)
	}
	_, err := Authenticate(context.Background(), db, "a@b.com", "senha-forte-123")
	for _, r := range releases {
		r()
	}
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("esperava ErrBusy: %v", err)
	}
}

func TestLimiterRefundOnSuccess(t *testing.T) {
	l := NewLoginLimiter(time.Minute, 2, 3)
	now := time.Now()
	for i := range 10 {
		if ok, _ := l.Attempt("ip", "a", now); !ok {
			t.Fatalf("sucesso %d não devolveu a tentativa", i)
		}
		l.Success("ip", "a")
	}
}
