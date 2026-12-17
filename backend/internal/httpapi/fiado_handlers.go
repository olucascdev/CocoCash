package httpapi

import "github.com/gin-gonic/gin"

// registerFiado registra as rotas de fiado no grupo de cliente autenticado (com CSRF).
// Escritas devem usar s.requireActive().
func (s *server) registerFiado(p *gin.RouterGroup) {}
