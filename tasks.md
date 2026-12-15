# CocoCash — Plano de implementação (tasks.md)

> Fonte de verdade: `spec.md` (v1.0). Este arquivo é o ponto de retomada: ao reiniciar uma sessão, reler `spec.md`, este plano e o estado do código antes de continuar.
>
> Legenda de estado: `[ ]` pendente · `[~]` em andamento/parcial · `[x]` concluída com evidência · `[!]` bloqueada (motivo registrado).

## 0. Descoberta do ambiente (registrada em 2026-12-14)

| Item | Resultado |
|---|---|
| Repositório | Apenas `spec.md`. Diretório não era repositório Git → `git init -b main` local (sem remoto, sem push). |
| Instruções locais | Não há `CLAUDE.md`, `AGENTS.md`, README, workflows, skills ou configuração de agentes no projeto. |
| Orquestração | Nenhuma orquestração de agentes configurada no repositório → execução **sequencial** por um único agente (coordenador = executor). |
| Toolchain | Go 1.27.4, Node 24.18, npm 12, Docker 29.10 (daemon ativo), FFmpeg 9.1. `sqlite3` CLI ausente (não necessário: backup via Go). |
| Whisper.cpp | **Nenhuma configuração disponível** (endpoint, modelo, rede, credenciais, versão). Sem acesso à VPS. → adapter HTTP configurável + mock para dev/testes; integração real **bloqueada** (TASK-044). |
| Aparelho/áudios reais | Indisponíveis → homologação real **bloqueada** (TASK-045). |
| Deploy/Dokploy/DNS | Sem acesso/autorização → apenas documentação e validação Docker local (TASK-046 bloqueada). |

### 0.1 Decisões e hipóteses (não bloqueantes)

- **D-01 Proxy same-origin:** o Next.js expõe `/api/*` por um Route Handler (`src/app/api/[...path]/route.ts`) que repassa ao backend em `BACKEND_INTERNAL_URL` (lido em runtime). Evita CORS e cookies cross-site e funciona igual em dev/Docker/Dokploy. Alternativa documentada: roteamento por path no proxy do Dokploy/Traefik.
- **D-02 Cookies:** `cc_access` (JWT HS256, HttpOnly, `Path=/api`), `cc_refresh` (opaco, HttpOnly, `Path=/api/v1/auth`), `cc_csrf` (não HttpOnly, double-submit). Todos `SameSite=Strict`, `Secure` configurável (`COOKIE_SECURE`, padrão `true`; `false` só em dev HTTP).
- **D-03 CSRF:** mutações exigem `Origin` (ou `Referer`) igual a `APP_ORIGIN` **e** header `X-CSRF-Token` igual ao cookie `cc_csrf` (exceto `login`, que exige só Origin).
- **D-04 Timestamps:** texto UTC `2006-01-02T15:04:05.000Z` (precisão fixa ms, comparável lexicograficamente).
- **D-05 Ticket médio:** `round_half_up(total/count)` em centavos inteiros (`(total + count/2) / count`); zero vendas → 0.
- **D-06 Relatórios:** consulta das vendas `completed` do intervalo `[start,end)` (UTC) e agregação em Go no fuso `APP_TIMEZONE`; `time/tzdata` embutido no binário.
- **D-07 Interpretador:** conservador. Quantidade > 1 sem marcador explícito de total (“no total”, “ao todo”, “total”) ou de unitário (“cada”, “por unidade”) → revisão. Ex.: “dois litros por trinta reais” (sem “no total”) → revisão `ambiguous_total_or_unit`.
- **D-08 Transcrição mock:** `TRANSCRIBER=mock` só permitido com `APP_ENV != production` (falha na inicialização caso contrário). O mock lê o texto de `MOCK_TRANSCRIPT_FILE` (se existir) ou usa “quinze reais”; conteúdo `__FAIL__` simula indisponibilidade.
- **D-09 Normalização:** FFmpeg converte para WAV PCM 16 kHz mono; duração derivada do tamanho do WAV. Formato aceito pelo Whisper real ainda a validar.
- **D-10 Endpoint Whisper:** hipótese do servidor de exemplo do whisper.cpp (`POST {WHISPER_BASE_URL}{WHISPER_INFERENCE_PATH}` multipart `file`, `language`, `response_format=json`, resposta `{"text": ...}`), path padrão `/inference`. `WHISPER_BASE_URL` obrigatório quando `TRANSCRIBER=whisper`. **Não validado.**
- **D-10b Usuário de UUID alheio:** `POST /voice` com `operation_id` de outra conta → `409 operation_conflict`, sem dados (não-retryable).
- **D-11 Validação de `sold_at`:** rejeita futuro além de `SOLD_AT_FUTURE_TOLERANCE` (padrão 10 min) e passado além de `SOLD_AT_MAX_AGE` (padrão 2160h/90 dias) com `422 invalid_sold_at`.
- **D-12 Status HTTP de voz:** 201 para criação (accepted ou needs_review), 200 para reenvio idempotente.
- **D-13 Sessão offline:** metadados do último usuário autenticado (`id`, `name`, `email`, nunca tokens) em IndexedDB (`meta.profile`). Apagados no logout → bloqueia acesso offline.
- **D-15 Whisper no mesmo Compose (decisão do usuário, 2026-12-14):** o usuário decidiu rodar o whisper.cpp como serviço `whisper` do próprio `docker-compose.yml` (rede privada, sem porta publicada), primeiro localmente e depois na VPS, em vez de reaproveitar a instância existente (spec §3.1/§13.2). Altera a premissa “não criar nova instância por padrão”; autorizado explicitamente. Consequências: medir CPU/RAM na VPS antes do deploy (a VPS pode já rodar outro Whisper), versão do whisper.cpp e modelo (multilíngue Base) fixados e com checksum, `WHISPER_BASE_URL=http://whisper:8080`. D-10 passa a ser validável localmente.
- **D-16 Groq opcional (decisão do usuário, 2026-12-14):** adapter de transcrição Groq (Whisper hospedado, API OpenAI-compatível) como 1ª opção **opcional**, com o whisper.cpp do Compose como reserva automática. **Desligado por padrão**: só ativa com `GROQ_API_KEY` definida. Ativar significa enviar o áudio a terceiro (exceção explícita à spec §5.2/§11, decisão do usuário); limites do plano gratuito devem ser respeitados (429 → reserva local). Chave nunca logada nem exposta ao frontend.
- **D-17 Orçamento de tempo do envio de voz:** backend conclui ou falha em ≤ 100 s (fila + FFmpeg + transcrição, incluindo reserva); proxy Next → backend ≤ 110 s; cliente aborta o `POST /voice` em 120 s; consultas/descarte em 15 s. Timeout no cliente = resultado desconhecido → reenvio do MESMO UUID.
- **D-18 Lançamento manual de valor (decisão do usuário, 2026-12-14):** substitui a proibição de cadastro manual avulso (spec §2.2/§8). Venda manual com `source='manual'`, criada por `POST /api/v1/sales` autenticado e com CSRF, **idempotente** por `operation_id` do cliente (`external_id`, `UNIQUE(user_id, source, external_id)` já existente), validada 1..MAX_SALE_CENTS, `sold_at` do momento da digitação (mesmas regras D-11). No cliente, entra na **mesma outbox** da voz (item `kind: 'manual'` com `amountCents`, sem áudio), então funciona offline e com 4G instável. Aparece no histórico com rótulo “Manual”, entra nos totais, pode ser editada/cancelada como as demais.
- **D-14 Frontend sem libs de estado global/ORM**; IndexedDB com wrapper próprio mínimo; gráfico em CSS (barras), sem biblioteca de gráficos.

## 1. Caminho crítico e paralelismo

Caminho crítico: TASK-004 → 005 → 006 → 008 → 009 → 012/013 → 017 → 021 → 023 → 026 → 031 → 032 → 042 → 043.

Grupos paralelizáveis com segurança (sem arquivos/migrations compartilhados), caso exista orquestração no futuro:
- P1 (após TASK-006): TASK-012 (interpretador, `internal/voice/parser*`) ‖ TASK-015 (intervalos, `internal/reports/period*`) ‖ TASK-011 (frontend skeleton).
- P2 (após TASK-021 e contrato `docs/api.md`): frontend (TASK-023..030) ‖ infra (TASK-036..038).
- Migrations: **somente o coordenador** cria/edita arquivos em `backend/migrations/`.

Nesta sessão: execução sequencial (sem orquestração disponível).

## 2. Tarefas

### Fase A — Descoberta e contratos

- [x] **TASK-001 — Inventário do ambiente e decisões**
  - Objetivo: registrar ambiente, bloqueios e decisões (seção 0). Spec §15.1, §16.
  - Dependências: —. Arquivos: `tasks.md`.
  - Aceite: seção 0 preenchida com evidências reais.
  - Evidência: comandos `go version`, `node -v`, `docker info`, `ffmpeg -version`, `ls -la` executados em 2026-12-14.
- [x] **TASK-002 — Contrato da API (`docs/api.md`)**
  - Evidência: `docs/api.md` (commits 39a531a, a098028): todas as rotas §8, objetos Sale/VoiceOperation, cookies/CSRF, tabela de códigos de erro, execução local; sem `POST /sales`.
  - Objetivo: rotas, payloads, códigos de erro estáveis, cookies/CSRF. Spec §8, §11.
  - Dependências: TASK-001. Arquivos: `docs/api.md`.
  - Aceite: todas as rotas da tabela §8 documentadas; nenhum `POST /sales`; códigos de erro listados.
  - Validação: revisão cruzada com handlers (TASK-043).
- [ ] **TASK-003 — Esquema lógico e migration inicial**
  - Objetivo: DDL de `users`, `refresh_sessions`, `sales`, `voice_operations`, `schema_migrations` com CHECK/UNIQUE/FK/índices. Spec §7.
  - Dependências: TASK-001. Arquivos: `backend/migrations/0001_init.sql`.
  - Aceite: `amount_cents > 0`, `status IN (...)`, `UNIQUE(user_id, source, external_id)`, `UNIQUE(sale_id)` em voice_operations, índices `(user_id, sold_at)`, `(user_id, status, sold_at)`.
  - Validação: teste de migration (TASK-006).

### Fase B — Fundação

- [ ] **TASK-004 — Estrutura do monorepo**
  - Objetivo: `.gitignore`, `.env.example` (sem segredos), `README.md` inicial, pastas `backend/`, `frontend/`, `docs/`. Spec §3.2, §13.1.
  - Dependências: TASK-001.
  - Aceite: `.env*` reais ignorados; `.env.example` sem valores secretos.
- [ ] **TASK-005 — Backend: módulo Go e configuração**
  - Objetivo: `go.mod` (Gin, modernc.org/sqlite, golang-jwt, x/crypto), `internal/config` com validação e falha clara. Spec §13.1.
  - Dependências: TASK-004. Arquivos: `backend/go.mod`, `backend/internal/config/`.
  - Aceite: falta de `JWT_SECRET` (<32 bytes), `APP_ORIGIN` ou `WHISPER_BASE_URL` (com whisper) → erro; mock proibido em produção.
  - Validação: `go test ./internal/config/...`.
- [ ] **TASK-006 — SQLite: conexão, pragmas e migrations**
  - Objetivo: abrir DB com `foreign_keys`, WAL, `busy_timeout`, `_txlock=immediate`, pool conservador; verificar pragmas aplicados; runner de migrations embutidas e versionadas. Spec §7.5.
  - Dependências: TASK-003, TASK-005. Arquivos: `backend/internal/database/`.
  - Aceite: pragmas verificados em teste; migrations idempotentes (rodar 2x não falha nem recria).
  - Validação: `go test ./internal/database/...`.
- [x] **TASK-007 — HTTP base (Gin)**
  - Evidência: `internal/httpapi/{server,errors,middleware}.go`, `cmd/api`. `TestHealthAndErrorsEnvelope`: `/healthz` 200 `{status:ok}`, 404/405 com envelope, panic → 500 `internal_error` sem stack/mensagem. Logs JSON só com método, rota-template, status, duração, error_code, operation_id (verificado em execução real).
  - Objetivo: router, `/healthz`, envelope de erro, recovery sem stack trace, logs sem conteúdo sensível. Spec §8, §8.4, §11.
  - Dependências: TASK-005. Arquivos: `backend/internal/httpapi/`, `backend/cmd/api/`.
  - Aceite: `/healthz` 200 sem detalhes; panics → 500 com envelope genérico.
- [x] **TASK-008 — Usuários, Argon2id e comando admin**
  - Evidência: `internal/auth/{password,users}.go` (Argon2id m=64MiB t=3 p=2, PHC, salt 16 B, comparação constante, dummy hash p/ usuário inexistente); `cmd/admin create-user|set-password` com senha só via stdin (sem eco em TTY), mínimo 10, sem default. `TestPasswordHashVerify`, `TestUsersAndAuthenticate` ok; execução manual: senha curta/vazia/e-mail duplicado rejeitados.
  - Objetivo: hash Argon2id (parâmetros documentados, salt aleatório, comparação constante); `cmd/admin create-user` lendo senha de stdin/env, sem default. Spec §7.1, §11.
  - Dependências: TASK-006. Arquivos: `backend/internal/auth/password.go`, `backend/internal/auth/users.go`, `backend/cmd/admin/`.
  - Aceite: email normalizado e único; senha nunca logada.
  - Validação: `go test ./internal/auth/...`.
- [x] **TASK-009 — Sessão JWT + refresh rotativo**
  - Evidência: `internal/auth/{tokens,sessions,ratelimit}.go` + handlers. HS256 fixo, iss/aud/sub/exp obrigatórios; refresh opaco 32 B (SHA-256 no banco), rotação atômica, reuso >30 s revoga a família; rate limit 5/(IP+e-mail) e 30/IP em 15 min → 429 + Retry-After. `TestJWT`, `TestRefreshRotationRevocationReuse`, `TestLoginLimiter`, `TestAuthFlow`, `TestLoginRateLimit` ok.
  - Objetivo: login/refresh/logout/me; access JWT HS256 (iss/aud/sub/exp validados, alg fixo), refresh opaco com hash SHA-256, rotação, revogação, detecção de reuso; rate limit de login. Spec §7.2, §8, §11.
  - Dependências: TASK-007, TASK-008. Arquivos: `backend/internal/auth/`.
  - Aceite: AC-01 (backend): rotas protegidas 401 sem cookie; refresh rotaciona; logout revoga; refresh revogado → 401.
  - Validação: `go test ./internal/auth/... ./internal/httpapi/...`.
- [x] **TASK-010 — CSRF (Origin + double-submit)**
  - Evidência: `middleware.go` (`csrf`, `requireOrigin`). `TestCSRF`/`TestAuthFlow`: sem token, origem errada ou login sem Origin → 403 `csrf_failed`; mutação não aplicada.
  - Objetivo: middleware D-03. Spec §11.
  - Dependências: TASK-009.
  - Aceite: mutação sem Origin correto ou sem token → 403 `csrf_failed`.
- [x] **TASK-011 — Frontend: esqueleto Next.js**
  - Objetivo: Next.js (App Router) + TS + Tailwind + Lucide, `output: standalone`, ESLint, Vitest, layout pt-BR mobile-first. Spec §3.
  - Dependências: TASK-004. Arquivos: `frontend/`.
  - Validação: `npm run lint`, `npm run typecheck`, `npm run build`.

  - Evidência 2026-12-14 (front): Next.js 16.5.1 + React 19.3 + TS + Tailwind 4.3 + lucide-react, `output: "standalone"`, ESLint (eslint-config-next), Vitest 5 + fake-indexeddb, Playwright 1.66. `npm run lint` → 0 problemas; `npm run typecheck` (`next typegen && tsc --noEmit`) → ok; `npm run build` → ok (/, /historico, /relatorios, /login estáticos; /api/[...path] dinâmico). Doc: `docs/frontend.md`.
### Fase C — Domínio/backend

- [x] **TASK-012 — Interpretador monetário determinístico**
  - Objetivo: `ParseResult{Status, AmountCents, Reason}`; tokenização, números por extenso e algarismos, centavos, coloquial (“sete e cinquenta”), unidades físicas, quantidade×unitário explícito, negação, alternativas, troco/desconto, limites, overflow. Spec §6.
  - Dependências: TASK-005. Arquivos: `backend/internal/voice/parser.go`, `parser_test.go`.
  - Aceite: todos os casos da tabela §6.2 + variantes; nenhum float; transcrição tratada como dado.
  - Validação: `go test ./internal/voice/ -run Parse -v` → PASS (38 casos); `go test ./...` e `go vet ./...` → PASS.
- [x] **TASK-013 — SalesService (registrar, editar, cancelar)**
  - Evidência: `internal/sales/sales.go` (`RegisterSaleInput` independente de origem, `RegisterTx` para transações de outros serviços). `TestRegisterEditCancelTotals` (50→45→40), `TestValidation` (limites, external_id único), `TestListPagination` ok.
  - Objetivo: `RegisterSaleInput` independente de origem (source, external_id, payment_method); validação 1..MAX_SALE_CENTS; edição só em `completed`; cancelamento lógico idempotente. Spec §7.3, §9, §12.
  - Dependências: TASK-006. Arquivos: `backend/internal/sales/`.
  - Aceite: AC-05, AC-06, AC-25 (domínio); transcrição e `sold_at` preservados na edição.
  - Validação: `go test ./internal/sales/...`.
- [x] **TASK-014 — Endpoints de vendas**
  - Evidência: `sales_handlers.go`: GET lista (`from`/`to` locais inclusivos, `status`, `limit`, `cursor`), GET/PATCH/cancel; sem `POST /sales`. `TestSalesListHTTP`, `TestVoiceFlowEditCancelResend` (409 `sale_canceled`), `TestUserIsolation` (404) ok.
  - Objetivo: `GET /sales` (filtros `from`/`to` locais, `status`, cursor), `GET /sales/:id`, `PATCH /sales/:id`, `POST /sales/:id/cancel`. Sem `POST /sales`. Spec §8.
  - Dependências: TASK-010, TASK-013.
  - Aceite: 404 para venda de outro usuário; 409 `sale_canceled` ao editar cancelada.
- [x] **TASK-015 — Intervalos de período em America/Sao_Paulo**
  - Objetivo: dia/semana(seg)/mês semiabertos, convertidos para UTC. Spec §9.5.
  - Dependências: TASK-005. Arquivos: `backend/internal/reports/period.go`.
  - Aceite: fronteiras 23:59/00:00 local, virada de mês/ano, semana iniciando segunda.
  - Validação: `go test ./internal/reports/ -run Period` → PASS; `go test ./...` e `go vet ./...` → PASS (inclui agregação pura).
- [x] **TASK-016 — Relatórios e resumo**
  - Evidência: `reports_handlers.go` usando `reports.PeriodRange`/`Aggregate` (Codex). `TestReportsExample` (50→45→40, ticket 1667/2000, semana seg-seg, mês 31 buckets, vazio = 0), `TestMidnightAttribution` ok.
  - Objetivo: `GET /reports?period&date` (total, contagem, ticket médio, série) e `GET /reports/summary` (dia/semana/mês com o mesmo instante, últimas vendas, revisões pendentes). Spec §8.3, §9.
  - Dependências: TASK-013, TASK-015.
  - Aceite: AC-13, AC-14 (backend); exemplo §9 (50→45→40).
- [x] **TASK-017 — Operações de voz: idempotência, revisão e descarte**
  - Evidência: `internal/voice/service.go` (BEGIN IMMEDIATE curta; reenvio devolve estado atual; resolver 1x; descarte idempotente; UUID alheio → conflito). `TestRecordIdempotentNoRevert`, `TestConcurrentRecord`, `TestReviewResolveDiscard`, `TestConcurrentResolve` ok (também com -race).
  - Objetivo: repositório/serviço `voice_operations`; criação atômica (op + venda) em transação curta; reenvio retorna existente; resolver uma única vez; descarte idempotente; sem reverter edição/cancelamento. Spec §7.4.
  - Dependências: TASK-013. Arquivos: `backend/internal/voice/service.go`.
  - Aceite: AC-09, AC-17, AC-24 (backend).
- [x] **TASK-018 — Isolamento entre usuários**
  - Evidência: `TestUserIsolation`: B recebe 404 em get/patch/cancel/voice/resolve/discard de A, 409 `operation_conflict` sem dados em POST /voice com UUID de A; listas/resumo de B vazios; dados de A intactos.
  - Objetivo: todas as consultas filtradas por `user_id` da autenticação. Spec §9.8.
  - Dependências: TASK-014, TASK-016, TASK-021.
  - Aceite: AC-18: outro usuário recebe 404/409 sem dados.
  - Validação: teste de integração HTTP com dois usuários.

### Fase D — Integração de transcrição

- [x] **TASK-019 — Interface Transcriber, adapter HTTP Whisper e mock**
  - Objetivo: `Transcriber` interface; adapter (D-10) com timeout, `language=pt`, sem tradução; erros tipados (indisponível, timeout, resposta inválida); mock (D-08). Spec §5.2.
  - Dependências: TASK-005. Arquivos: `backend/internal/transcription/`.
  - Validação: `go test ./internal/transcription -v -timeout 20s` → PASS (`httptest`: sucesso, timeout, 5xx, JSON inválido, sem fala); `go test ./...` e `go vet ./...` → PASS.
- [x] **TASK-020 — Validação e normalização de áudio**
  - Objetivo: limite de bytes (MaxBytesReader), MIME permitido, FFmpeg → WAV 16 kHz mono em arquivos temporários limpos, limite de duração, áudio vazio/corrompido. Spec §5.1.5, §5.2.
  - Dependências: TASK-019. Arquivos: `backend/internal/transcription/audio.go`.
  - Validação: `go test ./internal/transcription -v -timeout 20s` → PASS (FFmpeg `lavfi sine`, áudio corrompido, limites e limpeza temporária); `go test ./...` e `go vet ./...` → PASS.
- [x] **TASK-021 — `POST /voice` e rotas de voz**
  - Evidência: `voice_handlers.go`: multipart em streaming (sem temp files), reenvio 200 sem reprocessar, D-11, MIME via `transcription.AllowedMIME`, limitador → 503 `server_busy`+Retry-After, normalização FFmpeg com timeout 30 s, `ErrNoSpeech` → revisão `no_speech`, falha de Whisper sem registro (503/504). `TestTranscriptionFailures`, `TestVoiceValidation`, `TestReviewResolveTwiceAndDiscard`, `TestConcurrentVoiceResend` ok; smoke real com `cmd/api` + FFmpeg + mock: 201→200, áudio corrompido → 422.
  - Objetivo: endpoint multipart completo; limitador de concorrência com espera curta → 503 + `Retry-After`; `GET /voice/reviews`, `GET /voice/:id`, `POST /voice/:id/resolve`, `POST /voice/:id/discard`. Spec §5.1, §8.1, §8.2.
  - Dependências: TASK-012, TASK-017, TASK-020, TASK-010.
  - Aceite: AC-02/03/04/11/16/17/24 cobertos por testes de integração com mock.
- [x] **TASK-022 — Teste de integração real com o Whisper (serviço do Compose, D-15)**
  - Objetivo: teste opt-in (`WHISPER_INTEGRATION_URL`) contra a instância real. Spec §5.2, §14.1.
  - Dependências: TASK-019, TASK-047. (Antes bloqueada por falta de acesso; desbloqueada por D-15.)
  - Evidência local 2026-12-14: `WHISPER_INTEGRATION_URL=http://<IP-privado>:8080 WHISPER_INTEGRATION_WAV=/tmp/.../quinze-piper.wav WHISPER_INTEGRATION_CONTAINS=15 go test ./internal/transcription -run TestWhisperRealIntegration -race -v -count=1` → PASS; `POST /voice` autenticado com WAVs temporários → 1500/750/15000 centavos aceitos e `vendi um litro` em `needs_review` (`amount_missing`). Latências HTTP 0,57–0,66 s nesta máquina; áudios reais de vendedor/VPS ainda pendentes na TASK-044.

### Fase E — Frontend

- [x] **TASK-023 — Cliente HTTP e proxy same-origin**
  - Objetivo: Route Handler proxy (D-01); `apiFetch` com CSRF, renovação única (single-flight) em 401, erros tipados. Spec §3.1, §8.4.
  - Dependências: TASK-011, TASK-002.
  - Validação: testes Vitest do cliente (refresh uma vez; não repete em falha).
  - Evidência 2026-12-14 (front): `src/app/api/[...path]/route.ts` (BACKEND_INTERNAL_URL em runtime, stream `duplex: "half"`, `getSetCookie()` múltiplos, Origin/Cookie/X-CSRF-Token/X-Forwarded-For; 502 `unavailable` se backend fora) e `src/lib/api/client.ts` (CSRF double-submit, refresh single-flight, `409 refresh_superseded` repete 1x, `ApiError`). `client.test.ts` 10 testes ok. Smoke via proxy com backend real: login 200 com 3 Set-Cookie, POST /voice 201 → reenvio 200; container com backend inacessível → 502 envelope.
- [x] **TASK-024 — Login, sessão e proteção de rotas**
  - Objetivo: `/login`, provider de sessão (online, offline com perfil local, needs_login), guarda do grupo `(app)`, logout com alerta de pendências. Spec §4.1.
  - Dependências: TASK-023, TASK-031.
  - Aceite: AC-01, AC-10, AC-21 (frontend).
  - Evidência 2026-12-14 (front): `SessionProvider` (authenticated/offline/needs_login/anonymous), guarda em `(app)/layout`, logout exige conexão, alerta pendências e não apaga outbox. E2E: login inválido/válido, rota protegida → /login, logout bloqueia acesso, sessão expirada (cookies limpos) mantém fila e relogin da mesma conta envia, outra conta não envia pendências alheias (AC-01/10/21).
- [x] **TASK-025 — Formatação BRL/datas/entrada de valor**
  - Objetivo: `formatBRL`, `parseBRLInput` (sem float), horários em America/Sao_Paulo. Spec §1.1.
  - Dependências: TASK-011. Validação: Vitest.
  - Evidência 2026-12-14 (front): `src/lib/format.ts` (formatBRL, parseBRLInput sem float, datas em America/Sao_Paulo, isoWithOffset, divideCentsHalfUp). `format.test.ts` ok.
- [x] **TASK-026 — Gravador (MediaRecorder)**
  - Objetivo: hook com negociação de MIME, toque inicia/para, Cancelar, duração, limite, guarda contra duplo toque, liberação do microfone (stop tracks, visibilitychange/unmount), permissão negada. Spec §4.3, §5.1.
  - Dependências: TASK-011.
  - Evidência 2026-12-14 (front): `features/recorder/useRecorder.ts` (isTypeSupported webm/mp4/ogg, UUID+soldAt no início, 15 s, guarda 600 ms, stop tracks em parar/cancelar/unmount/visibilitychange/pagehide/track ended, erros denied/no_mic/unsupported/insecure/empty). E2E com mídia falsa do Chromium grava/para/cancela. **Não automatizado:** permissão negada e interrupção do dispositivo (validar no aparelho, TASK-045).
- [x] **TASK-027 — Página inicial `/`**
  - Objetivo: faturamento do dia, microfone, contagem, pendências, cartões semana/mês, últimas vendas, recibo com Editar/Desfazer, região `aria-live`. Spec §4.2, §4.3.
  - Dependências: TASK-024, TASK-026, TASK-032.
  - Evidência 2026-12-14 (front): total do dia, contagem, pendências, Semana/Mês, microfone, recibo “Venda registrada” com Editar/Desfazer, estados processando/aguardando conexão/falha/revisão, aria-live. Últimas vendas mostram só concluídas (canceladas só no Histórico). E2E fluxo/desfazer ok.
- [x] **TASK-028 — Histórico `/historico`**
  - Objetivo: lista paginada por data, filtro de período, status, seção de pendências (outbox + revisões), modal de edição com transcrição, cancelamento com confirmação. Spec §4.4.
  - Dependências: TASK-024, TASK-025.
  - Evidência 2026-12-14 (front): filtros Hoje/7/30 dias/datas + situação, cursor “Carregar mais”, agrupado por data, pendências locais + revisões do servidor, modal com transcrição, cancelamento com confirmação; canceladas com rótulo e “Ver” (sem edição). E2E ok.
- [x] **TASK-029 — Relatórios `/relatorios`**
  - Objetivo: Dia/Semana/Mês, navegação anterior/próximo/atual, total, contagem, ticket médio, gráfico de barras CSS, estados vazios, aviso de pendências e cache. Spec §4.5.
  - Dependências: TASK-024, TASK-016.
  - Evidência 2026-12-14 (front): Dia/Semana/Mês, anterior/próximo/voltar ao atual, total, contagem, ticket médio, média diária (dias decorridos, half-up), barras CSS com destaque, vazio R$ 0,00, aviso de pendências e cache. E2E ok (dia/semana/mês, período anterior vazio).
- [x] **TASK-030 — Resolução de revisões na UI**
  - Objetivo: confirmar/corrigir valor ou descartar revisão; somente online. Spec §4.3, §8.2.
  - Dependências: TASK-028.

  - Evidência 2026-12-14 (front): `ReviewDialog` (resolve/discard, online apenas, mensagens por `error.code`). E2E: revisão “vendi um litro” → 12,50; “dez ou quinze reais” descartada.
### Fase F — PWA/offline

- [x] **TASK-031 — IndexedDB: outbox, cache e perfil**
  - Objetivo: wrapper mínimo (`outbox`, `cache`, `meta`); `VoiceOutboxItem` da spec; erros de quota explícitos; `navigator.storage.persist()`. Spec §10.2.
  - Dependências: TASK-011.
  - Validação: Vitest + `fake-indexeddb`.
  - Evidência 2026-12-14 (front): `src/lib/idb.ts` (stores outbox/cache/meta, migração aditiva, `durability: strict`, StorageError quota), `features/offline/outbox.ts` (grava e relê antes de confirmar). Testes de quota e áudio vazio ok.
- [x] **TASK-032 — Motor de sincronização**
  - Objetivo: envio serial, lock entre abas (`navigator.locks` quando disponível), backoff exponencial limitado + `Retry-After`, gatilhos (init, `online`, `visibilitychange`, intervalo), recuperação de `uploading`, só itens do dono atual, remoção após estado terminal com UUID correspondente, `blocked` em erro definitivo. Spec §10.2.
  - Dependências: TASK-023, TASK-031.
  - Aceite: AC-08, AC-09, AC-10, AC-11 (cliente).
  - Validação: Vitest com fetch simulado.
  - Evidência 2026-12-14 (front): `features/offline/sync.ts`. `sync.test.ts` 19 testes ok (3 outbox + 16 sync: multipart, 401→refresh→retry, refresh_superseded, refresh falho mantém fila, 503 Retry-After, Whisper fora, resposta perdida sem duplicar, recuperação de uploading, owner diferente, blocked + descarte consultando GET /voice/:id, backoff). E2E offline→reconectar ok. Lock entre abas (`navigator.locks`) sem teste multi-aba automatizado.
- [x] **TASK-033 — Cache local de dados por conta**
  - Objetivo: snapshot de resumo/histórico em IndexedDB por `ownerId`, com `updatedAt`, exibido offline como desatualizado; limpeza no logout. Spec §10.1, AC-23.
  - Dependências: TASK-031.
  - Evidência 2026-12-14 (front): `features/offline/cache.ts` + `useCachedQuery` (snapshot por ownerId, `updatedAt`, limpeza 30 dias/logout/troca de conta). E2E offline mostra “Atualizado às … (sem conexão)” em Início e Relatórios.
- [x] **TASK-034 — Manifesto, ícones e Service Worker**
  - Objetivo: manifest completo (192/512/maskable), SW versionado com app shell (rotas + assets `_next/static`), navegação network-first com fallback, sem cachear `/api/*`; atualização preserva IndexedDB. Spec §10.1.
  - Dependências: TASK-011.
  - Aceite: AC-19 (build de produção, reload offline).
  - Evidência 2026-12-14 (front): `app/manifest.ts`, ícones 192/512/maskable/apple, `public/sw.js?v=<BUILD_ID>` (precache das 4 rotas + assets referenciados, network-first, nunca /api, limpa só caches cococash-*). E2E no build de produção: reload offline e navegação para /historico e /relatorios servidos pelo SW (AC-19 em Chromium; iOS pendente TASK-045).
- [x] **TASK-035 — Instruções de instalação e status de armazenamento**
  - Objetivo: dica simples de instalação (Android/iOS) sem depender de `beforeinstallprompt`. Spec §10.1.
  - Dependências: TASK-027.

  - Evidência 2026-12-14 (front): `InstallHint` (Android/iOS/outros) e aviso de armazenamento não persistente em Ajustes.
### Fase G — Infraestrutura e documentação

- [~] **TASK-036 — Dockerfiles**
  - Objetivo: backend multi-stage (CGO off) com FFmpeg, usuário não-root; frontend standalone não-root. Spec §13.2.
  - Dependências: TASK-021, TASK-034.
  - Validação: `docker build -t cococash-backend:local ./backend` → PASS (api/admin/backup, Go 1.27.4 CGO off); frontend Dockerfile em andamento com agente front.
  - Frontend (2026-12-14 (front)): `frontend/Dockerfile` + `.dockerignore` (node:24-alpine, npm ci, standalone, USER node, HOSTNAME=0.0.0.0, PORT=3000, BACKEND_INTERNAL_URL só em runtime, healthcheck /login). `docker build -t cococash-frontend:dev ./frontend` → ok; `docker run -e BACKEND_INTERNAL_URL=...` → /login 200, usuário `node`, proxy 502 envelope com backend inacessível.
- [~] **TASK-037 — Docker Compose**
  - Objetivo: frontend + backend, rede privada, volume `/data`, healthchecks, Whisper externo por `WHISPER_BASE_URL`. Spec §3.1, §13.2.
  - Dependências: TASK-036.
  - Validação: `docker compose config --quiet` → PASS; execução completa aguarda imagem do frontend.
- [x] **TASK-038 — Backup e restore**
  - Objetivo: `/app/backup` (SQLite `VACUUM INTO`, consistente com WAL), retenção 7 dias, `restore` documentado e testado em ambiente isolado. Spec §7.5.
  - Dependências: TASK-006.
  - Aceite: AC-20 (local). `go test ./cmd/backup/... -race -timeout 30s` → PASS; `scripts/restore.sh` → PASS em Compose isolado (snapshot voltou ao estado anterior à criação de usuário).
- [~] **TASK-039 — Documentação**
  - Objetivo: `README.md` (setup local), `docs/api.md`, `docs/deployment.md` (Dokploy, Whisper, proxy, backup), `docs/test-plan.md` (roteiro no celular, PoC Whisper). Spec §14.3.
  - Dependências: TASK-037, TASK-038.
  - Evidência desta parte: `docs/deployment.md` cobre Dokploy, proxy, Whisper existente, backup/restore, rollback e operação; README/test-plan fora deste pacote.

### Fase H — Testes e homologação

- [x] **TASK-040 — Integração backend com SQLite temporário**
  - Evidência: `internal/httpapi/httpapi_test.go` (13 testes HTTP reais com cookies). 2026-12-14: `go vet ./...` ok; `go test -count=1 ./...` ok; `go test -count=1 -race ./...` ok.
  - Objetivo: fluxo voz→venda→editar→cancelar→relatório; reenvio concorrente; resposta perdida; resolução dupla; Whisper indisponível; meia-noite; isolamento. Spec §14.1.
  - Dependências: TASK-021, TASK-016, TASK-018.
  - Validação: `go test ./... -race` (se disponível) e `go vet ./...`.
- [x] **TASK-041 — Testes unitários frontend**
  - Objetivo: formatação, outbox, sync, cliente/sessão. Dependências: TASK-032.
  - Validação: `npm test`.
  - Evidência 2026-12-14 (front): `npm test` → 3 arquivos, 76 testes ok (format, client, outbox/sync).
- [x] **TASK-042 — E2E (Playwright) com build de produção e transcrição mock**
  - Objetivo: login → gravação (mídia falsa do Chromium) → venda → editar → cancelar → relatório; offline → reload → reconectar → envio; Whisper indisponível; revisão. Spec §14.1.
  - Dependências: TASK-027..034.
  - Evidência 2026-12-14 (front): `npm run e2e` (standalone `node .next/standalone/server.js` + backend Go real, TRANSCRIBER=mock, Chromium com mídia falsa) → 7 testes ok (+1 de screenshots com SCREENSHOTS=1): fluxo completo, desfazer, offline→reload→reconectar, Whisper indisponível, revisão, logout/outra conta, sessão expirada. Screenshots 360x780 em `docs/screenshots/`. **Mock ≠ Whisper real.**
- [x] **TASK-043 — Validação Docker e persistência** (local, 2026-12-14, Head: `docker compose up -d --build --wait` do `docker-compose.yml` real em projeto isolado → frontend, backend e whisper healthy; só o frontend publica porta; admin create-user → login 200 pelo frontend → POST /voice pelo Whisper real 201 em 0,65 s → `docker compose down` + `up` sem `-v` → login 200 e revisão preservada → sw.js/manifest 200 → `/app/backup` gera snapshot. Stack de teste removida. Falta repetir na VPS.)
  - Objetivo: `docker compose up`, criar usuário, registrar venda via API, reiniciar containers, dados intactos; backup/restore. AC-15, AC-20.
  - Dependências: TASK-037, TASK-038.
- [!] **TASK-044 — PoC Whisper (gate de viabilidade)**
  - Objetivo: ≥20 áudios reais, precisão, latência, CPU/RAM. Spec §13.3. **Bloqueio:** sem VPS/áudios.
- [!] **TASK-045 — Homologação no aparelho real**
  - Objetivo: roteiro `docs/test-plan.md` no celular do vendedor (Android/Chrome; iOS se houver). **Bloqueio:** sem aparelho.
- [!] **TASK-046 — Deploy Dokploy autorizado**
  - Objetivo: deploy, HTTPS, proxy `/api`, backups agendados. **Bloqueio:** requer autorização e acesso.

- [x] **TASK-047 — Serviço whisper.cpp no Compose (D-15)**
  - Objetivo: imagem whisper.cpp server com versão fixada, modelo multilíngue Base com checksum, rede privada, healthcheck, limites de threads/CPU configuráveis; backend apontando para `http://whisper:8080`. Spec §5.2, §13.2–13.3.
  - Dependências: TASK-037. Responsável: Codex.
  - Aceite: `docker compose up` local transcreve áudio em português e o fluxo POST /voice cria venda com o valor falado; Whisper não exposto publicamente.
  - Evidência local 2026-12-14: `docker build -t cococash-whisper:v1.9.6 ./whisper`, SHA-256 `60ed5bc3...fa2efe` verificado; `docker compose config --quiet` e `docker compose up -d --build whisper backend` → PASS (projeto isolado, sem portas publicadas). `POST /inference` multipart D-10 → HTTP 200 JSON `text`; Whisper parado: backend `/healthz` 200 e `/voice` 503 retryable. `docker stats --no-stream`: 387–397% CPU e 277–287 MiB durante 16 inferências sequenciais; medidas só locais, VPS pendente.

- [x] **TASK-048 — Fila travada no Android (bug do usuário)**
  - Causa raiz (Head, 2026-12-14): nenhuma requisição tem timeout (`client.ts`, `sync.ts`); um `fetch` pendurado (troca 4G↔Wi-Fi, PWA congelado) deixa a promessa `running` do motor serial pendurada para sempre → fila inteira, “Tentar novamente” e o agendador presos; o descarte de item já tentado faz `GET /voice/:id` sem timeout e recusa offline → botão girando.
  - Correção: timeouts (D-17), item com prazo próprio que não bloqueia os demais, recuperação de `uploading` órfão, motor que abandona promessa pendurada ao voltar à tela/trocar rede, descarte que sempre termina (confirmação explícita quando o servidor não pode ser consultado), diagnóstico local por etapa, logs por etapa no backend, E2E de rede pendurada. Responsável: Claude Code (reenviada após o usuário reabrir os agentes). Mensagens enviadas caíram no shell; verificado que nenhuma linha executou (todas com erro de sintaxe do bash antes da execução).
  - Feito (Claude Code, 2026-12-14; commits 883e4df, 1600415, 27f1e0e, f15e278):
    - `client.ts`: toda chamada com prazo (15 s; `POST /voice` 120 s via `timeoutMs`), cobrindo corpo da resposta e valendo mesmo se o fetch ignorar o sinal; timeout → `ApiError` retryable `timeout` (resultado desconhecido → mesmo UUID).
    - `idb.ts`: `DB_VERSION 2` com store `diag` (migração aditiva, outbox preservada); prazo de 10 s em abrir/transações (`StorageError('timeout')`); `idbUpdate` atômico (descarte não é desfeito por update concorrente).
    - `sync.ts`: épocas por execução + watchdog de progresso (130 s); execução velha abandonada ao voltar à tela/online/troca de rede (15 s) e em “Tentar novamente” (3 s); resultados de execução abandonada ignorados; `uploading` órfão → `recovered`; lock Web Locks com prazo (5 s) e liberado no abandono (sem Web Locks: segue sem lock, servidor idempotente). **Regra da fila:** `network_error` e sobrecarga (429/503) param o lote; problema de UM item (`timeout`, `transcription_timeout`, `upstream_timeout`, resposta inesperada, erro definitivo) não para — item vai a `retry_wait`/`blocked` e o motor segue; 2 timeouts seguidos param o lote. Descarte sempre termina: item já tentado faz `GET /voice/:id` 15 s e só a operação com o MESMO UUID concilia sozinha; 404 (POST em andamento pode gravar depois), UUID diferente, offline/prazo/sessão/5xx → `needsConfirmation` e a UI pede confirmação explícita (`force` é a única via de remover); item em envio é abortado antes. (Ajuste da revisão do Codex.) Refresh: fetch + leitura do corpo num único prazo (single-flight sempre termina; revisão do Codex). “Nunca enviado” decidido na mesma transação IndexedDB da remoção (`removeOutboxItemIfUnsent`), nunca por retrato anterior (revisão do Codex).
    - `PendingList.tsx`: confirmação “Não foi possível confirmar se esta gravação já virou venda…”; “Enviando…” só com envio vivo. `SessionProvider.tsx`: gatilhos `online`/`visibilitychange`/`pageshow`/`resume`/`connection.change` → `engine.resume()`; prazos injetáveis só para E2E (`window.__COCOCASH_TEST_TIMEOUTS__`). Ajustes → **Diagnóstico** (`DiagnosticsPanel.tsx`, `diag.ts`): até 50 etapas por operation_id, sem áudio/texto/valor/token, botão copiar.
    - Proxy `route.ts`: 110 s até o backend → 504 `upstream_timeout` retryable.
    - Backend `httpapi`: deadline de 100 s no `POST /voice` (corpo, limitador, FFmpeg, transcrição; adaptador que ignora contexto é abandonado) → 504 `transcription_timeout` sem registro; logs `voice` por etapa (`received`, `lookup`, `limiter`, `normalize`, `transcribe`, `record`, `done` com `outcome`/`total_ms`).
  - Evidência: `go vet ./...` e `go test -race ./...` PASS (inclui `TestVoiceStageLogs`, `TestVoiceDeadline`); `npm run lint`, `typecheck`, `npm test` (125 testes; corrida retrato attempts 0 × POST iniciado (outra aba e mesma aba), refresh com corpo pendurado + nova renovação, corrida GET 404 antes do commit do POST, resposta inesperada no descarte, fetch pendurado, retry durante execução pendurada, epoch abandonada, órfão, lock preso, IDB pendurado, descarte offline/timeout, proxy 504), `npm run build` e `npm run e2e` 14/14 PASS (novo `e2e/fila-pendurada.spec.ts`: 1º POST nunca responde → 2º enviado; descarte sem servidor; reload com `uploading`).
  - Só no aparelho (TASK-045): troca real 4G↔Wi-Fi, PWA congelado em segundo plano/retomado, iOS Safari (Web Locks com `signal` exige 15.4+; sem ele roda sem lock).

- [x] **TASK-049 — Transcrição Groq opcional com reserva whisper.cpp (D-16)**. Responsável: Codex.
  - Evidência 2026-12-14: API, modelos, formatos, tamanho e limites gratuitos conferidos em `console.groq.com/docs/{api-reference,speech-to-text,rate-limits}`; adapter Groq, reserva local e configuração opcional cobertos por `httptest`. `go test -race ./...`, `go vet ./...` (backend), `docker compose config --quiet` e `git diff --check` → PASS. Teste Groq real opt-in ignorado sem `GROQ_API_KEY`; ativação e medição na VPS pendentes da decisão operacional do dono.

- [x] **TASK-050 — Lançamento manual: backend + fila (D-18)**. Endpoint `POST /api/v1/sales` idempotente; item `manual` na outbox/sync; ligação do `onSubmit` do componente de UI; testes Go, Vitest e E2E (inclusive offline e reenvio). Responsável: Claude Code, após TASK-048.
  - Feito (Claude Code, 2026-12-14; commits e9bf5be, d0d0421, dd1b663, 5a9bb51, 482f9e0):
    - Backend: `POST /api/v1/sales` (auth + CSRF) → `sales.RegisterManual`: `source='manual'`, `external_id=operation_id`; 201 criação, 200 reenvio com a venda no estado ATUAL (edição/cancelamento não revertem); mesmo UUID com outro valor/`sold_at` → devolve a existente sem alterar (vale o 1º envio; correção por PATCH); reenvio reconhecido antes de revalidar `sold_at`/valor (reenvio tardio não vira erro); concorrência resolvida pelo UNIQUE (perdedora devolve a vencedora); valida 1..MAX_SALE_CENTS e D-11. `GET /api/v1/sales/manual/:operation_id` para conciliar o descarte. `Sale` expõe `external_id`. `docs/api.md` atualizado (D-18 no lugar de “sem POST /sales”).
    - Frontend: item `kind:'manual'` (`amountCents`, sem áudio) na MESMA outbox (`enqueueManual`, salvo antes de enviar); mesmo motor/prazos/recuperação da TASK-048 (POST JSON com prazo de 15 s); terminal = `sale.external_id` igual; evento `sale_result` → recibo com OK/Editar/Desfazer e totais; descarte de item já enviado consulta `/sales/manual/:id` (só UUID igual concilia; 404/erro → confirmação). `onSubmit` do `ManualEntry` ligado (UUID + `sold_at` na hora). Rótulo “Manual” no Histórico; pendência manual identificada na lista. Itens antigos sem `kind` seguem como voz (sem migração).
  - Evidência: `go vet ./...` e `go test -race ./...` PASS (`manual_sales_test.go`: idempotência/edição/cancelamento/valor diferente/reenvio tardio, 8 envios simultâneos = 1 venda, isolamento entre contas + consulta por conta, validação 0/negativo/>máx/fracionado/texto/UUID/`sold_at`, CSRF/Origin/401 sem gravar); `npm run lint` (também após E2E), `typecheck`, `npm test` 142/142 (feedback: inversão sale_result→queued, reenvio cancelado sem anúncio de venda; manual: JSON sem áudio, ordem voz+manual, timeout com reenvio sem duplicar, offline, `external_id` divergente, 422 → blocked, descarte/conciliação, itens antigos), `build`, `npm run e2e` 18 PASS/1 skipped (`e2e/manual.spec.ts`: roteiro da TASK-051 itens 1–5 e 7, manual online + Desfazer + rótulo, offline → reconecta → 1 `operation_id`, resposta perdida → reenvio 200 sem duplicar).
  - Ajustes da revisão do Codex (13e0c25, fc9d45e): `queued` tardio não apaga recibo; venda devolvida já cancelada anuncia “já tinha sido desfeita” (Receipt existente mostra “Venda desfeita”); textos da fila mista: “envio(s) pendente(s)”, “Valor salvo” no manual.
  - Só no aparelho (TASK-045): teclado numérico real e folha com teclado aberto em Android/iOS.
- [x] **TASK-051 — UI: botão OK principal + tela de digitar valor**. Botão OK do recibo como ação principal (cheio, verde-limão, grande); componente `ManualEntry` (entrada em centavos, teclado numérico, botão “Registrar R$ X”) com `onSubmit(amountCents)`. Responsável: front.
  - Entregue 2026-12-14 (front): `Button` ganhou `size="lg"` (largura total, ≥ 52px, negrito); recibo “Venda registrada” com **OK** cheio verde-limão (#9acd32 / texto #0f160f, ≥ 7:1) como primeira ação, Editar/Desfazer secundários lado a lado abaixo; foco vai para o OK quando o recibo aparece só se o foco estava solto (corpo ou microfone). Descartada: OK no mesmo padrão; revisão: “Revisar agora” principal e “Depois” secundário. Nomes acessíveis inalterados (`OK`, `Editar`, `Desfazer`, `Depois`), E2E atuais continuam válidos.
  - `src/features/sales/ManualEntry.tsx`: `export function ManualEntry({ open, onClose, onSubmit }: { open: boolean; onClose(): void; onSubmit(amountCents: number): Promise<void> })` — folha inferior em `<dialog>` modal (foco preso, Esc/fundo/Cancelar/X fecham; bloqueado durante o envio), `data-testid="manual-entry"`; campo `data-testid="manual-amount"` `inputmode="numeric"` em centavos inteiros (cursor sempre no fim, máx. 9 dígitos, não-dígitos ignorados); 0 e > R$ 10.000,00 desabilitam com mensagem; botão `data-testid="manual-submit"` “Registrar R$ X,XX” (busy “Registrando…”), erro “Não foi possível registrar: <mensagem>” se rejeitar, fecha ao resolver. Helpers puros exportados: `centsFromTyped`, `manualAmountError`. Início: botão secundário “Digitar valor” (`data-testid="manual-open"`, ícone Keyboard) abaixo do microfone; `onSubmit` provisório lançava `Error('Em breve')` com `TODO(TASK-050)` — **ligado à outbox na TASK-050** (`enqueueManual` + `announceQueued`).
  - Evidência: Vitest `ManualEntry.test.ts` (jsdom; 22 casos: centavos, backspace, não-dígitos, limites 0/máx./máx.+1, botão desabilitado, onSubmit com inteiro, loading, erro, Cancelar/Esc/fundo). `npm run lint`, `typecheck`, `test` (101/101) e `build` → PASS. Não verificado em aparelho real.
  - **Roteiro E2E para o Claude Code incorporar na TASK-050** (e2e/** é dele):
    1. Recibo: após gravar, `receipt.getByRole('button', { name: 'OK' })` visível, é o primeiro botão do recibo, altura ≥ 52px; Editar e Desfazer na mesma linha abaixo; OK fecha o recibo.
    2. Abrir: Início → `manual-open` → `getByRole('dialog', { name: 'Digitar valor da venda' })` visível, foco no `manual-amount`, valor “R$ 0,00”, `manual-submit` desabilitado.
    3. Digitação: `pressSequentially('1')` → “R$ 0,01”; `'5'` → “R$ 0,15”; `'00'` → “R$ 15,00”; botão “Registrar R$ 15,00” habilitado; `Backspace` → “R$ 1,50”.
    4. Limites: digitar 10000000 → mensagem “O valor máximo de uma venda é R$ 10.000,00.” e botão desabilitado; apagar até 0 → desabilitado.
    5. Fechar: Esc fecha; reabrir volta a R$ 0,00; clique no fundo fecha; Cancelar fecha.
    6. Envio (depois da TASK-050): registrar R$ 15,00 → folha fecha, total do dia soma R$ 15,00, histórico com rótulo “Manual”; offline → fica na fila e envia ao reconectar sem duplicar (mesmo `operation_id`); reenvio idempotente.
    7. Mobile (viewport Pixel): folha encostada no rodapé, teclado numérico (`inputmode=numeric`), botões ≥ 44px.

## 3. Matriz de rastreabilidade AC → tarefas/testes

| AC | Tarefas | Testes |
|---|---|---|
| AC-01 | 009, 010, 024 | Go auth/httpapi; E2E login |
| AC-02 | 012, 021, 027 | Parser; integração voz; E2E |
| AC-03 | 012 | Parser (variantes) |
| AC-04 | 012, 021, 030 | Parser; integração review |
| AC-05 | 013, 014, 028 | sales; integração; E2E editar |
| AC-06 | 013, 014, 028 | sales; integração; E2E cancelar |
| AC-07 | 031, 032, 034 | Vitest outbox; E2E offline+reload |
| AC-08 | 032 | Vitest sync; E2E reconectar |
| AC-09 | 017, 032 | integração reenvio pós-edição/cancel; Vitest |
| AC-10 | 024, 032 | Vitest sync (401→refresh falha→mantém fila) |
| AC-11 | 019, 021, 032 | adapter httptest; integração 503; E2E falha |
| AC-12 | 015, 016, 021 | period/report fronteira; integração |
| AC-13 | 015, 016, 029 | period/report |
| AC-14 | 016, 029 | report vazio; E2E relatório |
| AC-15 | 037, 043 | Docker restart |
| AC-16 | 020, 021, 026 | áudio inválido; UI permissão |
| AC-17 | 017, 021 | integração resolver 2x |
| AC-18 | 018 | integração dois usuários |
| AC-19 | 034, 042 | E2E offline reload (build prod) |
| AC-20 | 038, 043 | backup/restore |
| AC-21 | 024, 032 | Vitest owner; UI logout |
| AC-22 | 031, 026 | Vitest quota; UI erro |
| AC-23 | 033 | UI cache “Atualizado às” |
| AC-24 | 017, 021 | integração concorrente |
| AC-25 | 003, 013 | migration/sales (sem Ton) |

## 4. Definição de pronto (spec §14.3) — acompanhamento

- [ ] Código no escopo, sem dependências pagas.
- [ ] Testes, lint, typecheck e builds com resultados reais documentados.
- [ ] Migrations reproduzíveis; dados persistentes em volume.
- [ ] Fluxos voz/correção/cancelamento/offline/relatórios demonstrados em ambiente de teste.
- [ ] Segurança mínima e isolamento verificados.
- [ ] Documentação de configuração, operação, backup/restore, execução local.
- [ ] Bloqueios externos registrados (TASK-022, 044, 045, 046).

## 5. Registro de execução

### 2026-12-14 — sessão 1 (coordenador)
- [x] TASK-001 concluída.
- [~] TASK-003: `backend/migrations/0001_init.sql` criado (STRICT, CHECK/UNIQUE/FK/índices). Validado por `go test ./internal/database/` → ok.
- [x] TASK-004: `.gitignore`, `.env.example` criados (README pendente em TASK-039).
- [~] TASK-005: `backend/go.mod` (Gin 1.12, modernc.org/sqlite 1.64, jwt/v5 5.4, x/crypto, uuid) + `internal/config` com validação. `go test ./internal/config/` → ok.
- [x] TASK-006: `internal/database` (pragmas por conexão verificados, `_txlock=immediate`, migrations idempotentes, `Backup` via `VACUUM INTO`, `IntegrityCheck`). `go test ./internal/database/` → ok.
- [x] TASK-012: `internal/voice/parser_test.go` cobre §6.2 e variantes (38 casos); `go test ./internal/voice/ -run Parse -v` → PASS.

- Revisão Head (2026-12-14): TASK-012/015/019/020 do Codex aprovadas após ajustes (commit 14090ba: mock com arquivo ausente usa default; `NewWhisper(..., language, ...)`). Verificado por Head: `go test -race -count=1 ./internal/{voice,reports,transcription,database,config}` → ok; probe com 25 frases extras no parser sem falsos positivos.

- Revisão Head do backend do Claude Code (2026-12-14): `go vet ./...` ok; `go test -count=1 -race ./...` ok (todos os pacotes). Aprovado, exceto 1 bug enviado para correção: renovação concorrente (reuso dentro do grace de 30 s) responde limpando cookies e apaga a sessão recém-rotacionada pela outra aba → logout indevido. **Corrigido** no commit 7096777 (409 `refresh_superseded` sem Set-Cookie; teste `TestConcurrentRefreshKeepsSession`), verificado por Head com `go test -race`. Contrato repassado ao front.

- Revisão Head da infra do Codex (2026-12-14, commits eb87cf3, a258761, 6c08288): aprovada. Smoke test real do container do backend (`docker build ./backend` + `docker run` com volume, TRANSCRIBER=mock, FFmpeg real com áudio Opus/WebM gerado): healthz ok → `admin create-user` → login 200 → POST /voice 201 → reenvio mesmo UUID 200 → `docker restart` → `/reports/summary` mantém 1 venda R$ 15,00 (intervalo do dia 03:00Z = meia-noite em São Paulo) → `/app/backup` gera arquivo 0600 como uid 10001. AC-15/AC-20 parcialmente evidenciados (só backend; falta Compose completo com frontend).

- Revisão Head do frontend do front (2026-12-14, commits 236b39e..288680c): aprovado. Head executou: `npm run lint` ok (0 problemas), `npm run typecheck` ok, `npm test` 76/76, `npm run e2e` 7/7 (build de produção + backend Go real + transcrição mock + mídia falsa do Chromium; screenshots pulado). Código revisado: sync (serial, owner, remoção só com estado terminal e UUID igual, retomada de `uploading`, 401 trava fila sem apagar), cliente (refresh single-flight, `refresh_superseded`), SW (nunca `/api`), proxy (Set-Cookie múltiplos, BACKEND_INTERNAL_URL em runtime). Visual conforme referência do usuário (docs/screenshots). Observação: o proxy repassa o X-Forwarded-For recebido; seguro com o frontend acessível só pelo proxy de borda (compose publica em 127.0.0.1) porque o Gin usa a entrada mais à direita não confiável — documentar em deployment. Prévia Docker local recriada com `frontend/Dockerfile` definitivo (uid node).

- Revisão Head do Whisper no Compose (D-15; commits 12af1b3, 21112cc, ab38cc9, c84f956): aprovada. whisper.cpp v1.9.6 com commit verificado, ggml-base.bin multilíngue com SHA-256 verificado no build, não-root, read-only, sem porta publicada, limites CPU/RAM, backend com `depends_on: service_started`. Head verificou na prévia local (frontend → proxy → backend → whisper reais): tom senoidal de 2 s → Whisper `[MÚSICA DE FUNDO]` → `needs_review no_speech`, HTTP 201 em 0,65 s. Precisão com voz humana real ainda não medida (TASK-044).

- Bug do usuário (recibo de venda reaparecia ao trocar de aba e voltar): causa = `lastResult` global no SessionProvider reaplicado ao remontar o VoiceRecorder. Corrigido pelo front (8eab53d: resultados só como eventos enquanto montado + Set de ids). Head revisou o diff e executou `npm run e2e` → 10 passed (inclui e2e/recibo.spec.ts com 3 casos), 1 skipped. Prévia recriada.

### Distribuição (pedido do usuário em 2026-12-14)
O usuário pediu para repassar o backend a outros agentes (Claude/Codex). Fronteiras:
- **Agente backend**: dono exclusivo de `backend/**` (TASK-002, 005 restante, 007–010, 012–021, 038, 040). Migrations: só adicionar novas (`0002_*.sql`), nunca editar `0001`.
- **Agente "Codex"**: `backend/internal/voice/parser*`, `backend/internal/reports/period*`/`aggregate*`, `backend/internal/transcription/**` (TASK-012, 015, 019, 020 — concluídas). Fase 2: `backend/Dockerfile`, `docker-compose.yml`, `backend/cmd/backup/`, `scripts/`, `docs/deployment.md` (TASK-036 backend, 037, 038, parte de 039).
- **Agente "Claude Code"**: `backend/internal/{auth,sales,httpapi}`, serviço/rotas de voz, `cmd/`, `go.mod`, `docs/api.md` (TASK-002, 007–010, 013, 014, 016–018, 021, 040).
- **Agente "front"**: `frontend/**` inteiro (TASK-011, 023–035, 041, 042).
- **Coordenador "Head" (esta sessão)**: revisão de código de todos, integração, `tasks.md`, infra Docker/backup/docs após backend e frontend estáveis (TASK-036–039, 043).
- Contrato compartilhado: `docs/api.md` + decisões D-01..D-14 acima. Mudança de contrato → registrar aqui antes.
