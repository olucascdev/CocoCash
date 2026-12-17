package auth

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/migrations"
)

func testDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(context.Background(), db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestPasswordHashVerify(t *testing.T) {
	h, err := HashPassword("senha-forte-123")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(h, "$argon2id$v=19$m=65536,t=3,p=2$") {
		t.Fatalf("formato inesperado: %s", h)
	}
	h2, _ := HashPassword("senha-forte-123")
	if h == h2 {
		t.Fatal("salt deveria ser aleatório")
	}
	if ok, err := VerifyPassword("senha-forte-123", h); !ok || err != nil {
		t.Fatalf("verify ok=%v err=%v", ok, err)
	}
	if ok, _ := VerifyPassword("senha-errada-123", h); ok {
		t.Fatal("senha errada aceita")
	}
	if _, err := VerifyPassword("x", "$argon2i$v=19$m=1,t=1,p=1$aaaa$bbbb"); !errors.Is(err, ErrInvalidHash) {
		t.Fatal("hash inválido não detectado")
	}
	if _, err := HashPassword("curta"); err == nil {
		t.Fatal("senha curta aceita")
	}
}

func TestUsersAndAuthenticate(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	now := time.Now()
	u, err := CreateUser(ctx, db, "  Vendedor@Example.COM ", "Seu Zé", "senha-forte-123", now)
	if err != nil {
		t.Fatal(err)
	}
	if u.Email != "vendedor@example.com" {
		t.Fatalf("email não normalizado: %q", u.Email)
	}
	if _, err := CreateUser(ctx, db, "vendedor@example.com", "Outro", "senha-forte-123", now); !errors.Is(err, ErrEmailTaken) {
		t.Fatalf("duplicado: %v", err)
	}
	if _, err := CreateUser(ctx, db, "nao-e-email", "X", "senha-forte-123", now); !errors.Is(err, ErrInvalidEmail) {
		t.Fatalf("email inválido: %v", err)
	}
	if got, err := Authenticate(ctx, db, "VENDEDOR@example.com", "senha-forte-123"); err != nil || got.ID != u.ID {
		t.Fatalf("auth: %v", err)
	}
	if _, err := Authenticate(ctx, db, "vendedor@example.com", "errada-errada"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("senha errada: %v", err)
	}
	if _, err := Authenticate(ctx, db, "ninguem@example.com", "senha-forte-123"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("inexistente: %v", err)
	}
	if err := SetPassword(ctx, db, "vendedor@example.com", "nova-senha-456"); err != nil {
		t.Fatal(err)
	}
	if _, err := Authenticate(ctx, db, "vendedor@example.com", "nova-senha-456"); err != nil {
		t.Fatal(err)
	}
}

func TestJWT(t *testing.T) {
	ti := TokenIssuer{Secret: []byte(strings.Repeat("k", 32)), TTL: 15 * time.Minute}
	now := time.Now()
	tok, _, err := ti.Issue("user-1", 0, now)
	if err != nil {
		t.Fatal(err)
	}
	if sub, err := ti.Verify(tok, now.Add(time.Minute)); err != nil || sub.UserID != "user-1" {
		t.Fatalf("verify: %v %+v", err, sub)
	}
	if _, err := ti.Verify(tok, now.Add(16*time.Minute)); err == nil {
		t.Fatal("expirado aceito")
	}
	other := TokenIssuer{Secret: []byte(strings.Repeat("x", 32)), TTL: time.Minute}
	if _, err := other.Verify(tok, now); err == nil {
		t.Fatal("assinatura de outro segredo aceita")
	}
	// alg none / outro algoritmo
	none, _ := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.RegisteredClaims{Subject: "user-1", Issuer: Issuer,
		Audience: jwt.ClaimStrings{Audience}, ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if _, err := ti.Verify(none, now); err == nil {
		t.Fatal("alg none aceito")
	}
	hs512, _ := jwt.NewWithClaims(jwt.SigningMethodHS512, jwt.RegisteredClaims{Subject: "user-1", Issuer: Issuer,
		Audience: jwt.ClaimStrings{Audience}, ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}).SignedString(ti.Secret)
	if _, err := ti.Verify(hs512, now); err == nil {
		t.Fatal("HS512 aceito")
	}
	wrongAud, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{Subject: "user-1", Issuer: Issuer,
		Audience: jwt.ClaimStrings{"outra"}, ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}).SignedString(ti.Secret)
	if _, err := ti.Verify(wrongAud, now); err == nil {
		t.Fatal("aud errada aceita")
	}
	noSub, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{Issuer: Issuer,
		Audience: jwt.ClaimStrings{Audience}, ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}).SignedString(ti.Secret)
	if _, err := ti.Verify(noSub, now); err == nil {
		t.Fatal("sem sub aceito")
	}
	noExp, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{Subject: "u", Issuer: Issuer,
		Audience: jwt.ClaimStrings{Audience}}).SignedString(ti.Secret)
	if _, err := ti.Verify(noExp, now); err == nil {
		t.Fatal("sem exp aceito")
	}
}

func TestRefreshRotationRevocationReuse(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	now := time.Now()
	u, err := CreateUser(ctx, db, "a@example.com", "A", "senha-forte-123", now)
	if err != nil {
		t.Fatal(err)
	}
	s := Sessions{DB: db, TTL: time.Hour}
	t1, err := s.Create(ctx, u.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	var stored string
	db.QueryRow(`SELECT token_hash FROM refresh_sessions`).Scan(&stored)
	if stored == t1 || stored != HashToken(t1) {
		t.Fatal("token deve ser persistido apenas como hash")
	}
	uid, t2, err := s.Rotate(ctx, t1, now)
	if err != nil || uid != u.ID || t2 == t1 {
		t.Fatalf("rotate: %v", err)
	}
	// Reuso dentro da janela de graça: rejeita, mas t2 continua válido.
	if _, _, err := s.Rotate(ctx, t1, now.Add(time.Second)); !errors.Is(err, ErrRefreshSuperseded) {
		t.Fatalf("reuso dentro da graça: %v", err)
	}
	_, t3, err := s.Rotate(ctx, t2, now.Add(2*time.Second))
	if err != nil {
		t.Fatalf("t2 deveria continuar válido: %v", err)
	}
	// Reuso fora da janela: revoga tudo, inclusive t3.
	if _, _, err := s.Rotate(ctx, t1, now.Add(time.Minute)); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatal("reuso aceito")
	}
	if _, _, err := s.Rotate(ctx, t3, now.Add(time.Minute)); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatal("família deveria ter sido revogada")
	}
	// Logout revoga.
	t4, _ := s.Create(ctx, u.ID, now)
	if err := s.Revoke(ctx, t4, now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Rotate(ctx, t4, now); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatal("revogado aceito")
	}
	// Expirado.
	t5, _ := s.Create(ctx, u.ID, now)
	if _, _, err := s.Rotate(ctx, t5, now.Add(2*time.Hour)); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatal("expirado aceito")
	}
	if _, _, err := s.Rotate(ctx, "desconhecido", now); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatal("desconhecido aceito")
	}
}

func TestLoginLimiter(t *testing.T) {
	l := NewLoginLimiter(15*time.Minute, 3, 5)
	now := time.Now()
	for i := 0; i < 3; i++ {
		if ok, _ := l.Allow("1.1.1.1", "a", now); !ok {
			t.Fatal("bloqueou cedo")
		}
		l.Fail("1.1.1.1", "a", now)
	}
	if ok, wait := l.Allow("1.1.1.1", "a", now); ok || wait <= 0 {
		t.Fatal("deveria bloquear o par")
	}
	if ok, _ := l.Allow("1.1.1.1", "b", now); !ok {
		t.Fatal("outro e-mail no mesmo IP ainda deveria passar")
	}
	l.Fail("1.1.1.1", "b", now)
	l.Fail("1.1.1.1", "c", now)
	if ok, _ := l.Allow("1.1.1.1", "d", now); ok {
		t.Fatal("deveria bloquear o IP")
	}
	if ok, _ := l.Allow("1.1.1.1", "a", now.Add(16*time.Minute)); !ok {
		t.Fatal("janela deveria expirar")
	}
}
