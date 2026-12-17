package httpapi

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/transcription"
	"github.com/cococash/backend/internal/voice"
)

func opJSON(o voice.Operation) gin.H {
	var sale any
	if o.Sale != nil {
		sale = saleJSON(*o.Sale)
	}
	return gin.H{
		"operation_id": o.ID, "status": o.Status, "transcription": strPtr(o.Transcription),
		"reason": strPtr(o.Reason), "sold_at": ts(o.SoldAt),
		"created_at": ts(o.CreatedAt), "updated_at": ts(o.UpdatedAt), "sale": sale,
	}
}

// voiceUpload é o conteúdo lido do multipart.
type voiceUpload struct {
	operationID string
	soldAt      string
	audio       []byte
	hasAudio    bool
	audioType   string
}

const (
	maxFieldBytes    = 256
	normalizeTimeout = 30 * time.Second
)

// readVoiceMultipart lê o multipart em streaming, sem arquivos temporários: campos
// pequenos e o áudio limitado a MaxAudioBytes (o excedente → 413).
func (s *server) readVoiceMultipart(c *gin.Context) (voiceUpload, error) {
	var up voiceUpload
	mt, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mt != "multipart/form-data" {
		return up, errUnsupportedMedia
	}
	maxAudio := s.Config.MaxAudioBytes
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxAudio+64<<10)
	mr, err := c.Request.MultipartReader()
	if err != nil {
		return up, errInvalidRequest
	}
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return up, multipartErr(err)
		}
		switch part.FormName() {
		case "operation_id", "sold_at":
			b, err := io.ReadAll(io.LimitReader(part, maxFieldBytes+1))
			if err != nil {
				return up, multipartErr(err)
			}
			if len(b) > maxFieldBytes {
				return up, errInvalidRequest
			}
			if part.FormName() == "operation_id" {
				up.operationID = string(b)
			} else {
				up.soldAt = string(b)
			}
		case "audio":
			if up.hasAudio {
				return up, errInvalidRequest
			}
			up.hasAudio = true
			up.audioType = part.Header.Get("Content-Type")
			b, err := io.ReadAll(io.LimitReader(part, maxAudio+1))
			if err != nil {
				return up, multipartErr(err)
			}
			if int64(len(b)) > maxAudio {
				return up, errAudioTooLarge
			}
			up.audio = b
		default:
			if _, err := io.Copy(io.Discard, io.LimitReader(part, 1<<20)); err != nil {
				return up, multipartErr(err)
			}
		}
		part.Close()
	}
	return up, nil
}

func multipartErr(err error) error {
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		return errAudioTooLarge
	}
	return errInvalidRequest
}

// voiceDeadline é o orçamento do POST /voice no backend (D-17): leitura do corpo,
// fila do limitador, FFmpeg e transcrição (incluindo reserva) terminam em até 100 s;
// estourou → 504 transcription_timeout retryable, sem registrar operação.
const voiceDeadline = 100 * time.Second

func (s *server) voiceBudget() time.Duration {
	if s.VoiceDeadline > 0 {
		return s.VoiceDeadline
	}
	return voiceDeadline
}

// voiceTrace registra as etapas do POST /voice com operation_id e durações. Nunca
// transcrição, áudio, valores, cookies ou tokens.
type voiceTrace struct {
	s     *server
	start time.Time
	opID  string
}

func (t *voiceTrace) log(stage string, attrs ...any) {
	base := []any{"stage", stage, "elapsed_ms", time.Since(t.start).Milliseconds()}
	if t.opID != "" {
		base = append(base, "operation_id", t.opID)
	}
	t.s.Logger.Info("voice", append(base, attrs...)...)
}

// done registra o desfecho: created|replayed|<código de erro>.
func (t *voiceTrace) done(outcome string) {
	t.log("done", "outcome", outcome, "total_ms", time.Since(t.start).Milliseconds())
}

func (t *voiceTrace) fail(c *gin.Context, err error) {
	t.done(mapError(err).Code)
	abortWithError(c, err)
}

// postVoice: POST /api/v1/voice (spec §5.1, §8.1; D-10b, D-11, D-12, D-17).
func (s *server) postVoice(c *gin.Context) {
	tr := &voiceTrace{s: s, start: time.Now()}
	deadline := tr.start.Add(s.voiceBudget())
	// O corpo (uplink lento no 4G) também entra no orçamento; best-effort.
	_ = http.NewResponseController(c.Writer).SetReadDeadline(deadline)
	reqCtx := c.Request.Context()
	ctx, cancel := context.WithDeadline(reqCtx, deadline)
	defer cancel()
	uid := userID(c)

	up, err := s.readVoiceMultipart(c)
	if err != nil {
		if time.Now().After(deadline) {
			err = errTranscriptionTimeout
		}
		tr.fail(c, err)
		return
	}
	opID, err := voice.ParseOperationID(up.operationID)
	if err != nil {
		tr.fail(c, err)
		return
	}
	tr.opID = opID
	c.Set(ctxKeyOpID, opID)
	tr.log("received", "audio_bytes", len(up.audio))

	// Reenvio: devolve a operação existente sem reprocessar o áudio.
	lookupStart := time.Now()
	existing, err := s.Voice.Lookup(ctx, uid, opID)
	tr.log("lookup", "found", err == nil, "lookup_ms", time.Since(lookupStart).Milliseconds())
	switch {
	case err == nil:
		tr.done("replayed")
		c.JSON(http.StatusOK, opJSON(existing))
		return
	case !errors.Is(err, voice.ErrOperationNotFound):
		tr.fail(c, classifyCtx(ctx, err)) // inclui ErrOperationConflict → 409 sem dados
		return
	}

	soldAt, err := voice.ValidateSoldAt(up.soldAt, s.now(), s.Config.SoldAtFutureTolerance, s.Config.SoldAtMaxAge)
	if err != nil {
		tr.fail(c, err)
		return
	}
	if !up.hasAudio {
		tr.fail(c, errAudioMissing)
		return
	}
	if len(up.audio) == 0 {
		tr.fail(c, errAudioEmpty)
		return
	}
	if !transcription.AllowedMIME(up.audioType) {
		tr.fail(c, errUnsupportedMedia)
		return
	}

	text, err := s.transcribe(ctx, uid, up.audio, tr)
	if err == nil && ctx.Err() != nil {
		// Terminou depois do prazo: o cliente pode já ter desistido; não registra.
		err = classifyCtx(ctx, ctx.Err())
	}
	if err != nil {
		s.Logger.Warn("transcription_failed", "operation_id", opID, "error_code", mapError(err).Code)
		tr.fail(c, err)
		return
	}

	// O registro é curto e não é cortado pelo prazo: uma vez decidido, grava inteiro.
	recStart := time.Now()
	op, created, err := s.Voice.Record(reqCtx, voice.RecordInput{UserID: uid, OperationID: opID, SoldAt: soldAt, Transcription: text})
	tr.log("record", "record_ms", time.Since(recStart).Milliseconds(), "ok", err == nil)
	if err != nil {
		tr.fail(c, err)
		return
	}
	status := http.StatusOK
	outcome := "replayed"
	if created {
		status = http.StatusCreated
		outcome = "created"
	}
	tr.done(outcome)
	c.JSON(status, opJSON(op))
}

type transcribeResult struct {
	text string
	err  error
}

// transcribe normaliza e transcreve sob o limitador de concorrência, respeitando o
// prazo de ctx mesmo que o adaptador ignore o contexto (a vaga do limitador só é
// liberada quando o trabalho de fato termina). "Sem fala" não é erro: devolve texto
// vazio para virar revisão `no_speech`.
func (s *server) transcribe(ctx context.Context, uid string, audio []byte, tr *voiceTrace) (string, error) {
	waitStart := time.Now()
	var release func()
	var err error
	if perUser, ok := s.Limiter.(interface {
		AcquireUser(context.Context, string) (func(), error)
	}); ok {
		release, err = perUser.AcquireUser(ctx, uid)
	} else {
		release, err = s.Limiter.Acquire(ctx)
	}
	tr.log("limiter", "wait_ms", time.Since(waitStart).Milliseconds(), "ok", err == nil)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", errTranscriptionTimeout
		}
		if errors.Is(err, transcription.ErrBusy) {
			return "", err
		}
		return "", errServerBusy()
	}
	done := make(chan transcribeResult, 1)
	go func() {
		defer release()
		text, err := s.normalizeAndTranscribe(ctx, audio, tr)
		done <- transcribeResult{text, err}
	}()
	select {
	case r := <-done:
		return r.text, r.err
	case <-ctx.Done():
		tr.log("abandoned")
		return "", classifyCtx(ctx, ctx.Err())
	}
}

func (s *server) normalizeAndTranscribe(ctx context.Context, audio []byte, tr *voiceTrace) (string, error) {
	wav := audio
	if s.Normalizer != nil {
		nStart := time.Now()
		nctx, cancel := context.WithTimeout(ctx, normalizeTimeout)
		var err error
		wav, err = s.Normalizer.Normalize(nctx, audio)
		cancel()
		tr.log("normalize", "normalize_ms", time.Since(nStart).Milliseconds(), "ok", err == nil)
		if err != nil {
			return "", classifyCtx(nctx, err)
		}
	}
	tStart := time.Now()
	text, err := s.Transcriber.Transcribe(ctx, wav)
	ok := err == nil || errors.Is(err, transcription.ErrNoSpeech)
	tr.log("transcribe", "transcribe_ms", time.Since(tStart).Milliseconds(), "ok", ok)
	if errors.Is(err, transcription.ErrNoSpeech) {
		return "", nil
	}
	if err != nil {
		return "", classifyCtx(ctx, err)
	}
	return text, nil
}

func classifyCtx(ctx context.Context, err error) error {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return errTranscriptionTimeout
	}
	if errors.Is(err, context.Canceled) {
		return errTranscriptionUnavailable()
	}
	return err
}

func (s *server) getVoice(c *gin.Context) {
	op, err := s.Voice.Get(c.Request.Context(), userID(c), c.Param("id"))
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, opJSON(op))
}

func (s *server) listReviews(c *gin.Context) {
	ops, err := s.Voice.PendingReviews(c.Request.Context(), userID(c), 200)
	if err != nil {
		abortWithError(c, err)
		return
	}
	items := make([]gin.H, 0, len(ops))
	for _, o := range ops {
		items = append(items, opJSON(o))
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (s *server) resolveVoice(c *gin.Context) {
	cents, err := readAmount(c)
	if err != nil {
		abortWithError(c, err)
		return
	}
	op, created, err := s.Voice.Resolve(c.Request.Context(), userID(c), c.Param("id"), cents)
	if err != nil {
		abortWithError(c, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, opJSON(op))
}

func (s *server) discardVoice(c *gin.Context) {
	op, err := s.Voice.Discard(c.Request.Context(), userID(c), c.Param("id"))
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.JSON(http.StatusOK, opJSON(op))
}
