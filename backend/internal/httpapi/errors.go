// Package httpapi expõe a API REST (Gin): roteamento, middlewares de segurança e handlers.
package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/cococash/backend/internal/admin"
	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/billing"
	"github.com/cococash/backend/internal/expenses"
	"github.com/cococash/backend/internal/fiado"
	"github.com/cococash/backend/internal/sales"
	"github.com/cococash/backend/internal/transcription"
	"github.com/cococash/backend/internal/voice"
)

// APIError é um erro com código estável, mensagem pt-BR e status HTTP.
type APIError struct {
	Status     int
	Code       string
	Message    string
	RetryAfter int  // segundos; 0 = sem header
	Retry      bool // força retryable=true fora de 429/5xx
}

func (e *APIError) Error() string { return e.Code }

// Retryable: falhas temporárias (429 e 5xx).
func (e *APIError) Retryable() bool {
	return e.Retry || e.Status == http.StatusTooManyRequests || e.Status >= 500
}

func apiErr(status int, code, msg string) *APIError {
	return &APIError{Status: status, Code: code, Message: msg}
}

var (
	errInvalidRequest    = apiErr(400, "invalid_request", "Requisição inválida.")
	errInvalidOpID       = apiErr(400, "invalid_operation_id", "Identificador da gravação inválido.")
	errInvalidCursor     = apiErr(400, "invalid_cursor", "Paginação inválida. Recarregue a lista.")
	errInvalidDate       = apiErr(400, "invalid_date", "Data inválida.")
	errInvalidPeriod     = apiErr(400, "invalid_period", "Período inválido.")
	errAudioMissing      = apiErr(400, "audio_missing", "Nenhum áudio foi enviado.")
	errUnauthenticated   = apiErr(401, "unauthenticated", "Sua sessão expirou. Entre novamente.")
	errInvalidCreds      = apiErr(401, "invalid_credentials", "E-mail, telefone ou senha incorretos.")
	errRefreshInvalid    = apiErr(401, "refresh_invalid", "Sua sessão expirou. Entre novamente.")
	errCSRF              = apiErr(403, "csrf_failed", "Requisição bloqueada por segurança. Recarregue a página.")
	errForbidden         = apiErr(403, "forbidden", "Você não tem acesso a este recurso.")
	errAccountBlocked    = apiErr(403, "account_blocked", "Sua conta está bloqueada. Regularize o pagamento para continuar.")
	errNotFound          = apiErr(404, "not_found", "Não encontrado.")
	errMethodNotAllowed  = apiErr(405, "method_not_allowed", "Método não permitido.")
	errRefreshSuperseded = &APIError{Status: 409, Code: "refresh_superseded", Retry: true,
		Message: "Sessão renovada em outra aba. Tente novamente."}
	errOpConflict       = apiErr(409, "operation_conflict", "Esta gravação não pode ser enviada por esta conta.")
	errSaleCanceled     = apiErr(409, "sale_canceled", "Esta venda foi cancelada e não pode ser alterada.")
	errOpDiscarded      = apiErr(409, "operation_discarded", "Esta gravação foi descartada.")
	errOpAccepted       = apiErr(409, "operation_already_accepted", "Esta gravação já virou uma venda. Para desfazer, cancele a venda.")
	errAudioTooLarge    = apiErr(413, "audio_too_large", "O áudio é grande demais. Grave uma mensagem mais curta.")
	errBodyTooLarge     = apiErr(413, "request_too_large", "Requisição grande demais.")
	errUnsupportedMedia = apiErr(415, "unsupported_media_type", "Formato de áudio não suportado.")
	errInvalidAmount    = apiErr(422, "invalid_amount", "Valor inválido.")
	errInvalidSoldAt    = apiErr(422, "invalid_sold_at", "Data/hora da gravação inválida. Confira o relógio do celular.")
	errAudioEmpty       = apiErr(422, "audio_empty", "O áudio está vazio.")
	errAudioInvalid     = apiErr(422, "audio_invalid", "Não foi possível ler o áudio. Grave novamente.")
	errAudioTooLong     = apiErr(422, "audio_too_long", "A gravação é longa demais. Fale só o valor.")
	errLoginTaken       = apiErr(409, "login_taken", "Já existe uma conta com este e-mail ou telefone.")
	errInvalidLogin     = apiErr(422, "invalid_login", "E-mail ou telefone inválido.")
	errDueDateRequired  = apiErr(422, "due_date_required", "Informe o vencimento de um cliente não isento.")
	errInvalidPayment   = apiErr(422, "invalid_payment", "Confira os dados do pagamento.")
	errPaymentConflict  = apiErr(409, "operation_conflict", "Este pagamento já foi registrado em outra conta.")
	errExceedsDebt      = apiErr(422, "amount_exceeds_debt", "O valor é maior que a dívida.")
	errExpenseCanceled  = apiErr(409, "expense_canceled", "Esta despesa foi cancelada e não pode ser alterada.")
	errInvalidQuantity  = apiErr(422, "invalid_quantity", "Quantidade inválida.")
	errInternal         = apiErr(500, "internal_error", "Erro inesperado. Tente novamente.")
	errUnavailable      = apiErr(503, "unavailable", "Serviço indisponível. Tente novamente.")
)

func errTooManyAttempts(retryAfter int) *APIError {
	e := apiErr(429, "too_many_attempts", "Muitas tentativas. Aguarde alguns minutos e tente de novo.")
	e.RetryAfter = retryAfter
	return e
}

func errServerBusy() *APIError {
	e := apiErr(503, "server_busy", "Muitos áudios sendo processados. Tentaremos de novo em instantes.")
	e.RetryAfter = 5
	return e
}

func errLoginBusy() *APIError {
	e := apiErr(503, "server_busy", "Servidor ocupado. Tente de novo em instantes.")
	e.RetryAfter = 2
	return e
}

func errTranscriptionUnavailable() *APIError {
	e := apiErr(503, "transcription_unavailable", "Não foi possível processar o áudio agora.")
	e.RetryAfter = 15
	return e
}

var errTranscriptionTimeout = apiErr(504, "transcription_timeout", "O processamento do áudio demorou demais. Tentaremos de novo.")

// mapError converte erros de domínio em APIError. Erros desconhecidos viram 500 genérico.
func mapError(err error) *APIError {
	var ae *APIError
	if errors.As(err, &ae) {
		return ae
	}
	switch {
	case errors.Is(err, fiado.ErrNotFound):
		return errNotFound
	case errors.Is(err, fiado.ErrExceedsDebt):
		return errExceedsDebt
	case errors.Is(err, fiado.ErrInvalidAmount):
		return errInvalidAmount
	case errors.Is(err, fiado.ErrInvalidName):
		return errInvalidRequest
	case errors.Is(err, expenses.ErrNotFound):
		return errNotFound
	case errors.Is(err, expenses.ErrCanceled):
		return errExpenseCanceled
	case errors.Is(err, expenses.ErrInvalidAmount):
		return errInvalidAmount
	case errors.Is(err, expenses.ErrInvalidDate):
		return errInvalidDate
	case errors.Is(err, expenses.ErrInvalidQuantity):
		return errInvalidQuantity
	case errors.Is(err, expenses.ErrInvalidInput):
		return errInvalidRequest
	case errors.Is(err, billing.ErrNotFound):
		return errNotFound
	case errors.Is(err, billing.ErrInvalidDate):
		return errInvalidDate
	case errors.Is(err, billing.ErrInvalidPayment):
		return errInvalidPayment
	case errors.Is(err, billing.ErrConflict):
		return errPaymentConflict
	case errors.Is(err, admin.ErrDueDateRequired):
		return errDueDateRequired
	case errors.Is(err, admin.ErrInvalidClient), errors.Is(err, auth.ErrInvalidName):
		return errInvalidRequest
	case errors.Is(err, auth.ErrEmailTaken):
		return errLoginTaken
	case errors.Is(err, auth.ErrInvalidEmail):
		return errInvalidLogin
	case errors.Is(err, sales.ErrNotFound), errors.Is(err, voice.ErrOperationNotFound), errors.Is(err, auth.ErrUserNotFound):
		return errNotFound
	case errors.Is(err, sales.ErrCanceled):
		return errSaleCanceled
	case errors.Is(err, sales.ErrInvalidAmount):
		return errInvalidAmount
	case errors.Is(err, sales.ErrInvalidCursor):
		return errInvalidCursor
	case errors.Is(err, sales.ErrInvalidInput):
		return errInvalidRequest
	case errors.Is(err, voice.ErrOperationConflict):
		return errOpConflict
	case errors.Is(err, voice.ErrOperationDiscarded):
		return errOpDiscarded
	case errors.Is(err, voice.ErrOperationAccepted):
		return errOpAccepted
	case errors.Is(err, voice.ErrInvalidOperationID):
		return errInvalidOpID
	case errors.Is(err, voice.ErrInvalidSoldAt):
		return errInvalidSoldAt
	case errors.Is(err, auth.ErrBusy):
		return errLoginBusy()
	case errors.Is(err, transcription.ErrBusy):
		return errServerBusy()
	case errors.Is(err, transcription.ErrEmptyAudio):
		return errAudioEmpty
	case errors.Is(err, transcription.ErrAudioTooLong):
		return errAudioTooLong
	case errors.Is(err, transcription.ErrInvalidAudio):
		return errAudioInvalid
	case errors.Is(err, transcription.ErrTimeout):
		return errTranscriptionTimeout
	case errors.Is(err, transcription.ErrUnavailable), errors.Is(err, transcription.ErrInvalidResponse):
		return errTranscriptionUnavailable()
	}
	return errInternal
}

// abortWithError escreve o envelope {error:{code,message,retryable}}.
func abortWithError(c *gin.Context, err error) {
	ae := mapError(err)
	if ae == errInternal {
		// Registra só o tipo/mensagem do erro interno (nunca corpo da requisição).
		c.Set(ctxKeyInternalErr, err.Error())
	}
	if ae.RetryAfter > 0 {
		c.Header("Retry-After", strconv.Itoa(ae.RetryAfter))
	}
	c.Set(ctxKeyErrCode, ae.Code)
	c.AbortWithStatusJSON(ae.Status, gin.H{"error": gin.H{
		"code": ae.Code, "message": ae.Message, "retryable": ae.Retryable(),
	}})
}
