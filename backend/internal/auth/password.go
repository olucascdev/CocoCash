// Package auth implementa usuários, hash de senha (Argon2id), access tokens JWT,
// sessões de refresh opacas com rotação/revogação e limitação de tentativas de login.
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Parâmetros Argon2id (RFC 9106 / OWASP: m=19 MiB, t=2, p=1 é o mínimo recomendado;
// usamos m=64 MiB, t=3, p=2 — ~100 ms em CPU de VPS modesta, aceitável para 1 usuário).
// Os parâmetros ficam codificados no hash (formato PHC), então podem ser elevados
// no futuro sem invalidar hashes antigos.
const (
	argonTime    uint32 = 3
	argonMemory  uint32 = 64 * 1024 // KiB
	argonThreads uint8  = 2
	argonKeyLen  uint32 = 32
	argonSaltLen        = 16

	// MinPasswordLen é o comprimento mínimo aceito no comando administrativo.
	MinPasswordLen = 10
	// maxPasswordLen evita trabalho excessivo com entradas enormes.
	maxPasswordLen = 256
)

var ErrInvalidHash = errors.New("hash de senha em formato inválido")

// HashPassword gera um hash Argon2id com salt aleatório no formato PHC:
// $argon2id$v=19$m=65536,t=3,p=2$<salt b64>$<hash b64>
func HashPassword(password string) (string, error) {
	if len(password) < MinPasswordLen {
		return "", fmt.Errorf("a senha deve ter pelo menos %d caracteres", MinPasswordLen)
	}
	if len(password) > maxPasswordLen {
		return "", fmt.Errorf("a senha deve ter no máximo %d caracteres", maxPasswordLen)
	}
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	b64 := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemory, argonTime, argonThreads, b64.EncodeToString(salt), b64.EncodeToString(key)), nil
}

// VerifyPassword compara em tempo constante a senha com o hash codificado.
func VerifyPassword(password, encoded string) (bool, error) {
	if len(password) > maxPasswordLen {
		return false, nil
	}
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false, ErrInvalidHash
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false, ErrInvalidHash
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil || m == 0 || t == 0 || p == 0 || m > 1<<21 || t > 20 {
		return false, ErrInvalidHash
	}
	b64 := base64.RawStdEncoding
	salt, err := b64.DecodeString(parts[4])
	if err != nil || len(salt) < 8 {
		return false, ErrInvalidHash
	}
	want, err := b64.DecodeString(parts[5])
	if err != nil || len(want) < 16 || len(want) > 128 {
		return false, ErrInvalidHash
	}
	got := argon2.IDKey([]byte(password), salt, t, m, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1, nil
}

// dummyHash é usado para igualar o custo de tempo quando o usuário não existe
// (reduz enumeração de contas por tempo de resposta).
var dummyHash = func() string {
	h, err := HashPassword("cococash-dummy-password-not-used")
	if err != nil {
		panic(err)
	}
	return h
}()
