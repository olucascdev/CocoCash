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

func TestGroqOptionalConfig(t *testing.T) {
	m := base()
	c, err := LoadFrom(env(m))
	if err != nil || c.GroqAPIKey != "" || c.GroqModel != "whisper-large-v3-turbo" || c.GroqTimeout.String() != "15s" {
		t.Fatalf("Groq defaults: %+v, %v", c, err)
	}
	m["GROQ_API_KEY"] = "test-private-key"
	c, err = LoadFrom(env(m))
	if err != nil || c.GroqAPIKey != "test-private-key" || c.GroqBaseURL != "https://api.groq.com/openai/v1" {
		t.Fatalf("Groq enabled: %v", err)
	}
	missingLocal := base()
	missingLocal["GROQ_API_KEY"] = "test-private-key"
	delete(missingLocal, "WHISPER_BASE_URL")
	if _, err := LoadFrom(env(missingLocal)); err == nil {
		t.Fatal("Groq requires local Whisper reserve")
	}
	withoutKey := base()
	withoutKey["GROQ_BASE_URL"] = "not a URL"
	withoutKey["GROQ_TIMEOUT"] = "bad"
	if _, err := LoadFrom(env(withoutKey)); err != nil {
		t.Fatalf("disabled Groq should ignore its settings: %v", err)
	}
	for name, mutate := range map[string]func(map[string]string){
		"invalid URL":                func(m map[string]string) { m["GROQ_BASE_URL"] = "https://secret:password@example.com?key=secret" },
		"insecure URL in production": func(m map[string]string) { m["GROQ_BASE_URL"] = "http://example.com" },
		"invalid model":              func(m map[string]string) { m["GROQ_MODEL"] = "unknown" },
		"invalid timeout":            func(m map[string]string) { m["GROQ_TIMEOUT"] = "bad" },
		"over budget":                func(m map[string]string) { m["GROQ_TIMEOUT"] = "30s" },
	} {
		t.Run(name, func(t *testing.T) {
			x := base()
			x["GROQ_API_KEY"] = "test-private-key"
			mutate(x)
			if _, err := LoadFrom(env(x)); err == nil || strings.Contains(err.Error(), "test-private-key") || strings.Contains(err.Error(), "password") {
				t.Fatalf("error not sanitized: %v", err)
			}
		})
	}
	m["APP_ENV"] = "development"
	m["APP_ORIGIN"] = "http://localhost:3000"
	m["TRANSCRIBER"] = "mock"
	m["COOKIE_SECURE"] = "false"
	m["GROQ_BASE_URL"] = "not a URL"
	m["GROQ_TIMEOUT"] = "bad"
	delete(m, "WHISPER_BASE_URL")
	if _, err := LoadFrom(env(m)); err != nil {
		t.Fatalf("mock must ignore Groq network settings: %v", err)
	}
}
