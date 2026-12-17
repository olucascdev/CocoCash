package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/cococash/backend/internal/database"
)

var (
	ErrInvalidRefresh = errors.New("sessão de refresh inválida")
	// ErrRefreshSuperseded: o token acabou de ser rotacionado (dentro de ReuseGrace) por
	// outra requisição concorrente; a sessão nova continua válida e o cliente deve apenas
	// repetir a requisição original com os cookies já atualizados.
	ErrRefreshSuperseded = errors.New("refresh já rotacionado por requisição concorrente")
)

// ReuseGrace é a janela em que a reapresentação de um refresh token recém-rotacionado
// (ex.: duas abas renovando ao mesmo tempo) é apenas rejeitada, sem revogar as demais
// sessões. Fora dela, o reuso é tratado como possível roubo e revoga todas as sessões
// do usuário.
const ReuseGrace = 30 * time.Second

// Sessions gerencia refresh tokens opacos (somente o hash SHA-256 é persistido).
type Sessions struct {
	DB  *sql.DB
	TTL time.Duration
}

func newOpaqueToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// HashToken devolve o hash hexadecimal SHA-256 do token opaco.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func (s Sessions) insert(ctx context.Context, q execer, userID string, now time.Time) (id, token string, err error) {
	token, err = newOpaqueToken()
	if err != nil {
		return "", "", err
	}
	id = uuid.NewString()
	_, err = q.ExecContext(ctx, `INSERT INTO refresh_sessions(id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
		id, userID, HashToken(token), database.FormatTime(now.Add(s.TTL)), database.FormatTime(now))
	return id, token, err
}

// Create abre uma nova sessão de refresh e devolve o token em claro (somente para o cookie).
func (s Sessions) Create(ctx context.Context, userID string, now time.Time) (string, error) {
	_, token, err := s.insert(ctx, s.DB, userID, now)
	return token, err
}

// CreateForLogin abre a sessão do login somente se a senha não foi trocada desde que o
// usuário foi lido (mesmo session_epoch).
func (s Sessions) CreateForLogin(ctx context.Context, u User, now time.Time) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var epoch int64
	if err := tx.QueryRowContext(ctx, `SELECT session_epoch FROM users WHERE id = ?`, u.ID).Scan(&epoch); err != nil {
		return "", err
	}
	if epoch != u.SessionEpoch {
		return "", ErrInvalidCredentials
	}
	_, token, err := s.insert(ctx, tx, u.ID, now)
	if err != nil {
		return "", err
	}
	return token, tx.Commit()
}

// Rotate valida o refresh token, revoga-o e emite um novo, atomicamente.
// Reuso de um token já rotacionado fora de ReuseGrace revoga todas as sessões do usuário.
// Devolve a época da sessão lida na MESMA transação: o access token emitido a partir dela
// deixa de valer se a senha for trocada depois.
func (s Sessions) Rotate(ctx context.Context, token string, now time.Time) (claims Claims, newToken string, err error) {
	if token == "" || len(token) > 256 {
		return Claims{}, "", ErrInvalidRefresh
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Claims{}, "", err
	}
	defer tx.Rollback()

	var id, uid, expires string
	var revoked, replacedBy sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT id, user_id, expires_at, revoked_at, replaced_by FROM refresh_sessions WHERE token_hash = ?`,
		HashToken(token)).Scan(&id, &uid, &expires, &revoked, &replacedBy)
	if errors.Is(err, sql.ErrNoRows) {
		return Claims{}, "", ErrInvalidRefresh
	}
	if err != nil {
		return Claims{}, "", err
	}
	nowS := database.FormatTime(now)
	if revoked.Valid {
		if replacedBy.Valid {
			revokedAt, perr := database.ParseTime(revoked.String)
			if perr != nil || now.Sub(revokedAt) > ReuseGrace {
				// Reuso suspeito: revoga toda a família de sessões do usuário.
				if _, err := tx.ExecContext(ctx, `UPDATE refresh_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`, nowS, uid); err != nil {
					return Claims{}, "", err
				}
				if err := tx.Commit(); err != nil {
					return Claims{}, "", err
				}
				return Claims{}, "", ErrInvalidRefresh
			}
			return Claims{}, "", ErrRefreshSuperseded
		}
		return Claims{}, "", ErrInvalidRefresh
	}
	if expires <= nowS {
		return Claims{}, "", ErrInvalidRefresh
	}
	var epoch int64
	if err := tx.QueryRowContext(ctx, `SELECT session_epoch FROM users WHERE id = ?`, uid).Scan(&epoch); err != nil {
		return Claims{}, "", err
	}
	newID, newToken, err := s.insert(ctx, tx, uid, now)
	if err != nil {
		return Claims{}, "", err
	}
	res, err := tx.ExecContext(ctx, `UPDATE refresh_sessions SET revoked_at = ?, replaced_by = ? WHERE id = ? AND revoked_at IS NULL`, nowS, newID, id)
	if err != nil {
		return Claims{}, "", err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return Claims{}, "", ErrInvalidRefresh
	}
	if err := tx.Commit(); err != nil {
		return Claims{}, "", err
	}
	return Claims{UserID: uid, SessionEpoch: epoch}, newToken, nil
}

// Revoke revoga a sessão do token informado (logout). Idempotente; token desconhecido não é erro.
func (s Sessions) Revoke(ctx context.Context, token string, now time.Time) error {
	if token == "" || len(token) > 256 {
		return nil
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE refresh_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`,
		database.FormatTime(now), HashToken(token))
	return err
}

// PurgeExpired remove sessões expiradas há mais de 7 dias (manutenção).
func (s Sessions) PurgeExpired(ctx context.Context, now time.Time) (int64, error) {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM refresh_sessions WHERE expires_at < ?`, database.FormatTime(now.Add(-7*24*time.Hour)))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
