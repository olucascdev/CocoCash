// Command api inicia o servidor HTTP do CocoCash.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	_ "time/tzdata" // fuso America/Sao_Paulo embutido (D-06)

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/config"
	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/internal/httpapi"
	"github.com/cococash/backend/internal/sales"
	"github.com/cococash/backend/internal/transcription"
	"github.com/cococash/backend/internal/voice"
	"github.com/cococash/backend/migrations"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(logger); err != nil {
		logger.Error("falha ao iniciar", "error", err.Error())
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	gin.SetMode(gin.ReleaseMode)

	db, err := database.Open(cfg.SQLitePath)
	if err != nil {
		return fmt.Errorf("abrir banco: %w", err)
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	err = database.Migrate(ctx, db, migrations.FS)
	cancel()
	if err != nil {
		return fmt.Errorf("migrations: %w", err)
	}

	var tr transcription.Transcriber
	switch cfg.Transcriber {
	case "whisper":
		w, err := transcription.NewWhisper(cfg.WhisperBaseURL, cfg.WhisperInferencePath, cfg.WhisperLanguage, cfg.WhisperTimeout)
		if err != nil {
			return err
		}
		tr = w
		if cfg.GroqAPIKey != "" {
			g, err := transcription.NewGroq(cfg.GroqBaseURL, cfg.GroqAPIKey, cfg.GroqModel, cfg.WhisperLanguage, cfg.GroqTimeout)
			if err != nil {
				return err
			}
			tr = transcription.Fallback{Primary: g, Secondary: w, Logger: logger}
			logger.Info("Groq primary transcription enabled", "model", cfg.GroqModel)
		}
	case "mock": // config.Load já proíbe em produção (D-08)
		logger.Warn("TRANSCRIBER=mock: transcrição simulada (somente desenvolvimento/testes)")
		tr = transcription.Mock{TranscriptFile: cfg.MockTranscriptFile}
	}
	var norm transcription.Normalizer
	if cfg.AudioNormalize {
		norm = transcription.NewFFmpegNormalizer(cfg.MaxAudioBytes, cfg.MaxAudioDuration)
	}

	now := time.Now
	ss := &sales.Service{DB: db, MaxCents: cfg.MaxSaleCents, Now: now}
	sessions := auth.Sessions{DB: db, TTL: cfg.RefreshTTL}
	router, err := httpapi.NewRouter(httpapi.Deps{
		Config: cfg, DB: db,
		Tokens:       auth.TokenIssuer{Secret: cfg.JWTSecret, TTL: cfg.AccessTTL},
		Sessions:     sessions,
		LoginLimiter: auth.NewLoginLimiter(15*time.Minute, 5, 30),
		Sales:        ss,
		Voice:        &voice.Service{DB: db, Sales: ss, Parser: voice.Parser{MaxCents: cfg.MaxSaleCents}, Now: now},
		Transcriber:  tr,
		Normalizer:   norm,
		Limiter:      transcription.NewLimiter(cfg.WhisperConcurrency, cfg.WhisperQueueWait),
		Logger:       logger,
		Now:          now,
	})
	if err != nil {
		return err
	}

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		// Fila de espera + normalização + Whisper + margem.
		WriteTimeout:   cfg.WhisperQueueWait + cfg.WhisperTimeout + 60*time.Second,
		IdleTimeout:    120 * time.Second,
		MaxHeaderBytes: 32 << 10,
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// Limpeza periódica de sessões expiradas.
	go func() {
		t := time.NewTicker(6 * time.Hour)
		defer t.Stop()
		for {
			if n, err := sessions.PurgeExpired(sigCtx, time.Now()); err != nil {
				logger.Warn("purge de sessões falhou", "error", err.Error())
			} else if n > 0 {
				logger.Info("sessões expiradas removidas", "count", n)
			}
			select {
			case <-sigCtx.Done():
				return
			case <-t.C:
			}
		}
	}()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("api iniciada", "port", cfg.Port, "env", cfg.Env, "transcriber", cfg.Transcriber)
		errCh <- srv.ListenAndServe()
	}()
	select {
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-sigCtx.Done():
		logger.Info("encerrando")
		shCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := srv.Shutdown(shCtx); err != nil {
			return err
		}
	}
	return nil
}
