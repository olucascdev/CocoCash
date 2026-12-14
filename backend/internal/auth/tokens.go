package auth

import (
	"errors"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	// Issuer e Audience fixos do access token.
	Issuer   = "cococash"
	Audience = "cococash-api"
)

var ErrInvalidToken = errors.New("token inválido")

// TokenIssuer emite e valida access tokens JWT HS256.
type TokenIssuer struct {
	Secret []byte
	TTL    time.Duration
}

// Issue gera um access token com iss, aud, sub, iat, nbf e exp.
func (t TokenIssuer) Issue(userID string, now time.Time) (string, time.Time, error) {
	exp := now.Add(t.TTL)
	claims := jwt.RegisteredClaims{
		Issuer:    Issuer,
		Audience:  jwt.ClaimStrings{Audience},
		Subject:   userID,
		IssuedAt:  jwt.NewNumericDate(now),
		NotBefore: jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(exp),
	}
	s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(t.Secret)
	return s, exp, err
}

// Verify valida algoritmo (somente HS256), assinatura, exp/nbf, iss, aud e sub.
// Devolve o ID do usuário (sub).
func (t TokenIssuer) Verify(token string, now time.Time) (string, error) {
	if token == "" || len(token) > 4096 {
		return "", ErrInvalidToken
	}
	parsed, err := jwt.ParseWithClaims(token, &jwt.RegisteredClaims{}, func(*jwt.Token) (any, error) {
		return t.Secret, nil
	},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(Issuer),
		jwt.WithAudience(Audience),
		jwt.WithExpirationRequired(),
		jwt.WithIssuedAt(),
		jwt.WithTimeFunc(func() time.Time { return now }),
		jwt.WithLeeway(5*time.Second),
	)
	if err != nil || !parsed.Valid {
		return "", ErrInvalidToken
	}
	claims, ok := parsed.Claims.(*jwt.RegisteredClaims)
	if !ok || claims.Subject == "" {
		return "", ErrInvalidToken
	}
	return claims.Subject, nil
}
