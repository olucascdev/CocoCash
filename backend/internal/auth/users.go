package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/mail"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
)

var (
	ErrUserNotFound       = errors.New("usuário não encontrado")
	ErrEmailTaken         = errors.New("e-mail já cadastrado")
	ErrInvalidEmail       = errors.New("e-mail inválido")
	ErrInvalidName        = errors.New("nome inválido")
	ErrInvalidCredentials = errors.New("credenciais inválidas")
)

// User é a identidade pública (sem hash de senha).
type User struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"-"`
}

// NormalizeEmail aplica trim + minúsculas e valida o formato.
func NormalizeEmail(email string) (string, error) {
	e := strings.ToLower(strings.TrimSpace(email))
	if e == "" || len(e) > 254 {
		return "", ErrInvalidEmail
	}
	addr, err := mail.ParseAddress(e)
	if err != nil || addr.Address != e {
		return "", ErrInvalidEmail
	}
	return e, nil
}

// CreateUser cria um usuário com senha Argon2id. Usado somente pelo comando administrativo.
func CreateUser(ctx context.Context, db *sql.DB, email, name, password string, now time.Time) (User, error) {
	e, err := NormalizeEmail(email)
	if err != nil {
		return User{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 100 {
		return User{}, ErrInvalidName
	}
	hash, err := HashPassword(password)
	if err != nil {
		return User{}, err
	}
	u := User{ID: uuid.NewString(), Email: e, Name: name, CreatedAt: now.UTC()}
	_, err = db.ExecContext(ctx, `INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)`,
		u.ID, u.Email, u.Name, hash, database.FormatTime(now))
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return User{}, ErrEmailTaken
		}
		return User{}, err
	}
	return u, nil
}

// SetPassword troca a senha de um usuário existente (comando administrativo).
func SetPassword(ctx context.Context, db *sql.DB, email, password string) error {
	e, err := NormalizeEmail(email)
	if err != nil {
		return err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `UPDATE users SET password_hash = ? WHERE email = ?`, hash, e)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrUserNotFound
	}
	return nil
}

func scanUser(row *sql.Row) (User, string, error) {
	var u User
	var hash, created string
	if err := row.Scan(&u.ID, &u.Email, &u.Name, &hash, &created); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, "", ErrUserNotFound
		}
		return User{}, "", err
	}
	u.CreatedAt, _ = database.ParseTime(created)
	return u, hash, nil
}

// GetUserByID busca a identidade pública.
func GetUserByID(ctx context.Context, db *sql.DB, id string) (User, error) {
	u, _, err := scanUser(db.QueryRowContext(ctx, `SELECT id, email, name, password_hash, created_at FROM users WHERE id = ?`, id))
	return u, err
}

// Authenticate valida e-mail/senha. Sempre executa uma verificação Argon2id, mesmo se
// o usuário não existir, e devolve o mesmo erro genérico nos dois casos.
func Authenticate(ctx context.Context, db *sql.DB, email, password string) (User, error) {
	e, err := NormalizeEmail(email)
	if err != nil {
		_, _ = VerifyPassword(password, dummyHash)
		return User{}, ErrInvalidCredentials
	}
	u, hash, err := scanUser(db.QueryRowContext(ctx, `SELECT id, email, name, password_hash, created_at FROM users WHERE email = ?`, e))
	if errors.Is(err, ErrUserNotFound) {
		_, _ = VerifyPassword(password, dummyHash)
		return User{}, ErrInvalidCredentials
	}
	if err != nil {
		return User{}, err
	}
	ok, err := VerifyPassword(password, hash)
	if err != nil {
		return User{}, err
	}
	if !ok {
		return User{}, ErrInvalidCredentials
	}
	return u, nil
}
