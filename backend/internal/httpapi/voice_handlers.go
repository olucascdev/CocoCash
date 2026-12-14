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

// postVoice: POST /api/v1/voice (spec §5.1, §8.1; D-10b, D-11, D-12).
func (s *server) postVoice(c *gin.Context) {
	ctx := c.Request.Context()
	uid := userID(c)
	up, err := s.readVoiceMultipart(c)
	if err != nil {
		abortWithError(c, err)
		return
	}
	opID, err := voice.ParseOperationID(up.operationID)
	if err != nil {
		abortWithError(c, err)
		return
	}
	c.Set(ctxKeyOpID, opID)

	// Reenvio: devolve a operação existente sem reprocessar o áudio.
	existing, err := s.Voice.Lookup(ctx, uid, opID)
	switch {
	case err == nil:
		c.JSON(http.StatusOK, opJSON(existing))
		return
	case !errors.Is(err, voice.ErrOperationNotFound):
		abortWithError(c, err) // inclui ErrOperationConflict → 409 sem dados
		return
	}

	soldAt, err := voice.ValidateSoldAt(up.soldAt, s.now(), s.Config.SoldAtFutureTolerance, s.Config.SoldAtMaxAge)
	if err != nil {
		abortWithError(c, err)
		return
	}
	if !up.hasAudio {
		abortWithError(c, errAudioMissing)
		return
	}
	if len(up.audio) == 0 {
		abortWithError(c, errAudioEmpty)
		return
	}
	if !transcription.AllowedMIME(up.audioType) {
		abortWithError(c, errUnsupportedMedia)
		return
	}

	text, err := s.transcribe(ctx, up.audio)
	if err != nil {
		s.Logger.Warn("transcription_failed", "operation_id", opID, "error_code", mapError(err).Code)
		abortWithError(c, err)
		return
	}

	op, created, err := s.Voice.Record(ctx, voice.RecordInput{UserID: uid, OperationID: opID, SoldAt: soldAt, Transcription: text})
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

// transcribe normaliza e transcreve sob o limitador de concorrência. "Sem fala" não é
// erro: devolve texto vazio para virar revisão `no_speech`.
func (s *server) transcribe(ctx context.Context, audio []byte) (string, error) {
	release, err := s.Limiter.Acquire(ctx)
	if err != nil {
		if errors.Is(err, transcription.ErrBusy) {
			return "", err
		}
		return "", errServerBusy()
	}
	defer release()
	start := time.Now()
	wav := audio
	if s.Normalizer != nil {
		nctx, cancel := context.WithTimeout(ctx, normalizeTimeout)
		wav, err = s.Normalizer.Normalize(nctx, audio)
		cancel()
		if err != nil {
			return "", classifyCtx(nctx, err)
		}
	}
	text, err := s.Transcriber.Transcribe(ctx, wav)
	s.Logger.Info("transcription", "duration_ms", time.Since(start).Milliseconds(), "ok", err == nil || errors.Is(err, transcription.ErrNoSpeech))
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
