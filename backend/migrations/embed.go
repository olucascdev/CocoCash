// Package migrations embute as migrations SQL versionadas.
// Somente o coordenador cria/edita arquivos neste diretório; nunca editar uma migration já aplicada.
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
