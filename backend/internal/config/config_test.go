package config

import (
	"strings"
	"testing"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func base() map[string]string {
	return map[string]string{
		"APP_ENV":          "production",
		"APP_ORIGIN":       "https://caixa.exemplo.com",
		"JWT_SECRET":       strings.Repeat("x", 40),
		"WHISPER_BASE_URL": "http://whisper:8080",
	}
}

func TestLoadValid(t *testing.T) {
	c, err := LoadFrom(env(base()))
	if err != nil {
		t.Fatal(err)
	}
	if c.MaxSaleCents != 1_000_000 || c.WhisperInferencePath != "/inference" || c.Timezone.String() != "America/Sao_Paulo" {
		t.Fatalf("defaults inesperados: %+v", c)
	}
	if !c.CookieSecure {
		t.Fatal("COOKIE_SECURE deveria ser true por padrão")
	}
}

func TestLoadErrors(t *testing.T) {
	cases := map[string]func(m map[string]string){
		"sem segredo":            func(m map[string]string) { delete(m, "JWT_SECRET") },
		"segredo curto":          func(m map[string]string) { m["JWT_SECRET"] = "curto" },
		"sem origem":             func(m map[string]string) { delete(m, "APP_ORIGIN") },
		"origem http prod":       func(m map[string]string) { m["APP_ORIGIN"] = "http://x.com" },
		"sem whisper":            func(m map[string]string) { delete(m, "WHISPER_BASE_URL") },
		"mock em produção":       func(m map[string]string) { m["TRANSCRIBER"] = "mock" },
		"cookie inseguro prod":   func(m map[string]string) { m["COOKIE_SECURE"] = "false" },
		"duração inválida":       func(m map[string]string) { m["JWT_ACCESS_TTL"] = "abc" },
		"inteiro inválido":       func(m map[string]string) { m["MAX_SALE_CENTS"] = "-1" },
		"timezone inválido":      func(m map[string]string) { m["APP_TIMEZONE"] = "Marte/Base" },
		"transcriber inexistent": func(m map[string]string) { m["TRANSCRIBER"] = "openai" },
	}
	for name, mut := range cases {
		t.Run(name, func(t *testing.T) {
			m := base()
			mut(m)
			if _, err := LoadFrom(env(m)); err == nil {
				t.Fatal("esperava erro")
			}
		})
	}
}

func TestMockAllowedInDevelopment(t *testing.T) {
	m := base()
	m["APP_ENV"] = "development"
	m["APP_ORIGIN"] = "http://localhost:3000"
	m["TRANSCRIBER"] = "mock"
	m["COOKIE_SECURE"] = "false"
	delete(m, "WHISPER_BASE_URL")
	if _, err := LoadFrom(env(m)); err != nil {
		t.Fatal(err)
	}
}
