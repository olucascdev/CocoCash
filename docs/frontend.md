# CocoCash — Frontend (PWA Next.js)

Next.js 16.5 (App Router) + TypeScript + Tailwind 4 + lucide-react, `output: "standalone"`. Interface pt-BR, mobile-first (360–430 px), tema escuro verde com acento verde-limão e fonte JetBrains Mono (self-hosted no build via `next/font`, funciona offline). Sem biblioteca de estado global nem de gráficos (D-14).

## Estrutura

```text
frontend/src/
├── app/
│   ├── api/[...path]/route.ts   # proxy same-origin → BACKEND_INTERNAL_URL (D-01)
│   ├── login/page.tsx
│   ├── (app)/layout.tsx         # guarda de sessão + cabeçalho + navegação inferior
│   ├── (app)/page.tsx           # Início
│   ├── (app)/historico/page.tsx
│   ├── (app)/relatorios/page.tsx
│   ├── manifest.ts              # /manifest.webmanifest
│   └── layout.tsx               # fonte, metadados, SessionProvider, registro do SW
├── components/                  # AppShell, BottomNav, Dialog (<dialog> nativo), Announcer (aria-live), ui
├── features/
│   ├── auth/SessionProvider.tsx # estados: loading | authenticated | offline | needs_login | anonymous
│   ├── offline/                 # outbox.ts, sync.ts, cache.ts, useCachedQuery.ts, PendingList.tsx
│   ├── recorder/                # useRecorder.ts (MediaRecorder), VoiceRecorder.tsx (microfone + recibo)
│   ├── expenses/                # despesas (aba /despesas), sobra de cocos e média por coco
│   └── sales/                   # api.ts, SaleEditDialog, ReviewDialog, AmountField
├── lib/                         # api/client.ts (apiFetch), idb.ts, format.ts
└── types/api.ts                 # tipos do contrato docs/api.md
public/sw.js                     # Service Worker versionado
```

## Contrato e sessão

- Segue `docs/api.md`. Todas as chamadas vão para `/api/v1/*` na mesma origem; o Route Handler repassa ao backend lendo `BACKEND_INTERNAL_URL` **em runtime** (corpo em streaming com `duplex: "half"`, `Set-Cookie` múltiplos preservados, `Origin`/`Cookie`/`X-CSRF-Token`/`X-Forwarded-For` repassados, sem cache). Backend inacessível → `502 {"error":{"code":"unavailable",...}}`.
- `apiFetch` (`lib/api/client.ts`): `credentials: same-origin`; mutações enviam `X-CSRF-Token` = cookie `cc_csrf`; em `401` chama `POST /auth/refresh` uma vez (single-flight) e repete; `409 refresh_superseded` → repete uma vez sem pedir login; erros tipados `ApiError {status, code, message, retryable, retryAfter}` (`status 0` = rede).
- **Nenhum token é lido ou guardado pelo JS** (cookies HttpOnly). O IndexedDB guarda só o perfil `{id,name,email}` (D-13), a outbox e snapshots de dados.
- Offline com perfil local → app abre e grava. Sessão perdida (refresh falhou) → `needs_login`: a fila é mantida e o login sugere a mesma conta. Login de outra conta não envia pendências alheias (aviso explícito). Logout exige conexão, alerta se houver pendências (oferece enviar agora), não apaga a outbox, limpa perfil e cache da conta e bloqueia o acesso offline.

## Gravação e outbox

- Toque inicia/novo toque para; Cancelar; duração visível; limite 15 s; guarda contra duplo toque (600 ms); MIME negociado com `MediaRecorder.isTypeSupported` (webm/opus → mp4 → ogg); `operation_id` (`crypto.randomUUID`) e `sold_at` (ISO com offset) gerados no início; microfone liberado ao parar/cancelar/sair da tela/`visibilitychange`/fim da trilha.
- Ao parar: `VoiceOutboxItem` (spec §10.2) é gravado no IndexedDB **antes** do envio e relido para confirmar; falha/quota → erro explícito “o áudio NÃO foi salvo”. `navigator.storage.persist()` é solicitado.
- Sync (`features/offline/sync.ts`): serial, lock entre abas (`navigator.locks`, `ifAvailable`), só itens do `ownerId` atual, recupera `uploading`, remove o Blob somente após `200/201` com `operation_id` igual e status `accepted|needs_review|discarded`. Rede/5xx/429/504 → `retry_wait` com backoff exponencial (5 s → 5 min) ou `Retry-After` (até 10 min); erros definitivos (4xx de validação) → `blocked` com “Tentar novamente”/“Descartar”. Descarte de item já tentado consulta `GET /voice/:id` antes (offline: não descarta). Gatilhos: init, `online`, `visibilitychange`, intervalo de 30 s e próximo `nextAttemptAt`.

## PWA

- Manifest: nome, nome curto, ícones 192/512/maskable, `start_url`/`scope` `/`, `display: standalone`, cores `#121812`, `lang: pt-BR`.
- `public/sw.js`, registrado só em produção como `/sw.js?v=<BUILD_ID>` (cada build = caches novos). Precache de `/`, `/historico`, `/relatorios`, `/login` e dos assets `/_next/static` referenciados nelas; navegação network-first com fallback ao cache; `/_next/static` cache-first; **`/api/*` nunca é interceptado**. A ativação apaga apenas caches `cococash-*` antigos — IndexedDB/outbox são preservados. `BUILD_ID` pode ser fixado no build (`ARG BUILD_ID` no Dockerfile).
- Dica de instalação Android/iOS em Ajustes (não depende de `beforeinstallprompt`).
- Dados de dashboard/histórico/relatórios ficam em snapshots por conta no IndexedDB (`updatedAt`, limpeza após 30 dias e no logout); exibidos offline com “Atualizado às … (sem conexão). Gravações pendentes não estão incluídas.”

## Comandos

```bash
cd frontend
npm ci
npm run dev          # desenvolvimento (SW desativado); BACKEND_INTERNAL_URL=http://localhost:8080
npm run lint
npm run typecheck    # next typegen && tsc --noEmit
npm test             # Vitest + fake-indexeddb
npm run build
npm run e2e          # Playwright: build de produção (standalone) + backend Go real com TRANSCRIBER=mock
SCREENSHOTS=1 npx playwright test screenshots   # gera docs/screenshots/*.png (360x780)
```

E2E: `e2e/start-backend.sh` compila `backend/cmd/{api,admin}`, cria banco novo e usuários de teste, sobe a API na porta `18181` com `TRANSCRIBER=mock` (`MOCK_TRANSCRIPT_FILE=e2e/.tmp/transcript.txt`, `__FAIL__` simula Whisper fora). `e2e/start-frontend.sh` roda `next build` (pule com `E2E_SKIP_BUILD=1`) e `node .next/standalone/server.js` na porta `3917`. Chromium com `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`. Requer Go, FFmpeg e `npx playwright install chromium`.

## Docker

```bash
docker build -t cococash-frontend ./frontend            # opcional: --build-arg BUILD_ID=<versão>
docker run -p 3000:3000 -e BACKEND_INTERNAL_URL=http://backend:8080 cococash-frontend
```

`node:24-alpine`, multi-stage (`npm ci` → `npm run build` → standalone + `.next/static` + `public`), `USER node`, `HOSTNAME=0.0.0.0`, `PORT=3000`, healthcheck em `/login`. `BACKEND_INTERNAL_URL` não entra no build.

## Limites conhecidos

- Sem transcrição no aparelho nem envio com o app fechado (spec §10.3).
- Validação em aparelho real (Android/Chrome, iOS/Safari) e com Whisper real pendente (TASK-044/045).
- O teste offline usa `context.setOffline` do Chromium; iOS/Safari tem regras próprias de armazenamento e SW.
