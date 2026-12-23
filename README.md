# CocoCash

PWA mobile-first para um vendedor de água de coco registrar o faturamento **falando o valor da venda**. O fluxo é **abrir → falar → registrar**: ele toca no microfone, diz “quinze reais”, e a venda entra nos totais do dia, da semana e do mês. Não há formulário nem PDV.

<p align="center">
  <img src="docs/screenshots/inicio.png" alt="Tela inicial" width="240">
  <img src="docs/screenshots/inicio-recibo.png" alt="Venda registrada" width="240">
  <img src="docs/screenshots/relatorios-semana.png" alt="Relatórios da semana" width="240">
</p>

> **Status:** MVP em desenvolvimento. A especificação completa está em [`spec.md`](spec.md), que é a fonte de verdade. O plano, as decisões e as evidências de cada tarefa estão em [`tasks.md`](tasks.md). Ainda não houve teste com a voz real do vendedor nem deploy em produção.

## Funcionalidades

- **Registro por voz:** a transcrição é feita por um whisper.cpp self-hosted. O valor é extraído por um interpretador **determinístico** em Go, sem LLM e sem API paga.
- **Interpretação conservadora:** frases como “sete e cinquenta”, “R$ 15,00”, “cento e cinquenta reais” e “dois litros, quinze reais cada” são aceitas. Quando o valor é ambíguo ou não aparece (“vendi um litro”, “dez ou quinze reais”), a gravação vai para **revisão**. O sistema nunca inventa valor.
- **Correção depois do registro:** cada venda mostra um recibo com Editar/Desfazer. É possível editar o valor ou cancelar a venda (o cancelamento é lógico, o registro é preservado) e resolver ou descartar revisões.
- **Relatórios:** visões de dia, semana e mês, com navegação por períodos anteriores, total, número de vendas, ticket médio e gráfico. Os cálculos usam o fuso `America/Sao_Paulo`.
- **Despesas:** gastos do dia a dia por categoria, com o que sobrou no dia, semana e mês, e a média de venda por coco a partir da sobra contada no fim do dia.
- **Offline:** o áudio é salvo no IndexedDB **antes** do envio e sincronizado automaticamente quando houver conexão, com o app aberto e a sessão válida. É idempotente por UUID: um reenvio nunca duplica uma venda.
- **PWA instalável:** manifesto, service worker versionado e app shell disponível offline após o primeiro acesso.
- **Segurança:** JWT de curta duração com refresh token rotativo, cookies HttpOnly/SameSite e proteção CSRF (Origin e double-submit). Nenhum token é guardado em `localStorage` ou IndexedDB.

## Arquitetura

```text
Celular (PWA) ──HTTPS, mesma origem──▶ frontend (Next.js) ──/api/* proxy──▶ backend (Go + Gin) ──▶ SQLite (volume /data)
       │                                                                          │
   IndexedDB (fila de áudios)                                                     └─rede privada─▶ whisper (whisper.cpp)
```

| Camada | Tecnologia |
|---|---|
| Frontend | Next.js 16 (App Router), TypeScript, Tailwind CSS 4, lucide-react |
| Backend | Go 1.27, Gin, `database/sql` + `modernc.org/sqlite` (sem CGO) |
| Banco | SQLite em WAL, migrations SQL versionadas, valores em **centavos inteiros** |
| Transcrição | whisper.cpp v1.9.6, modelo multilíngue `ggml-base.bin` (checksum verificado), FFmpeg para normalizar o áudio |
| Infra | Docker Compose (frontend, backend e whisper), pensado para Dokploy |

```text
.
├── spec.md / tasks.md       especificação e plano de execução
├── backend/                 API Go (cmd/api, cmd/admin, cmd/backup, internal/*, migrations/)
├── frontend/                PWA Next.js (src/app, src/features, public/sw.js, e2e/)
├── whisper/                 imagem do whisper.cpp server
├── scripts/                 backup.sh e restore.sh
└── docs/                    api.md, deployment.md, frontend.md, screenshots/
```

## Rodando com Docker (recomendado)

Pré-requisitos: Docker com Compose v2. O primeiro build compila o whisper.cpp e baixa o modelo (~150 MB).

```bash
cp .env.example .env
```

Para uso **local**, ajuste o `.env` assim:

```dotenv
APP_ENV=development
APP_ORIGIN=http://localhost:3000
COOKIE_SECURE=false
JWT_SECRET=<gere com: openssl rand -base64 48>
```

Depois suba os serviços e crie o usuário:

```bash
docker compose up -d --build

# cria o usuário do vendedor (a senha é lida da entrada padrão, mínimo 10 caracteres)
printf '%s\n' 'sua-senha-aqui' | docker compose exec -T backend /app/admin create-user --email vendedor@exemplo.com --name Vendedor
```

Acesse **http://localhost:3000**. Só o frontend publica porta, e por padrão apenas em `127.0.0.1`. O backend e o Whisper ficam na rede privada do Compose.

> O microfone exige contexto seguro: funciona em `localhost` no computador, mas **no celular só funciona com HTTPS**, ou seja, com o deploy ou com um túnel.

## Desenvolvimento

**Backend** (Go 1.27 e, se `AUDIO_NORMALIZE=true`, FFmpeg instalado):

```bash
cd backend
export APP_ENV=development APP_ORIGIN=http://localhost:3000 COOKIE_SECURE=false \
       SQLITE_PATH=./data/dev.db TRANSCRIBER=mock JWT_SECRET="$(openssl rand -base64 48)"
go run ./cmd/api
printf '%s\n' 'senha-de-teste-123' | go run ./cmd/admin create-user --email vendedor@example.com --name Vendedor
```

Com `TRANSCRIBER=mock`, que **só é permitido fora de produção**, a transcrição é simulada: o padrão é “quinze reais”. Defina `MOCK_TRANSCRIPT_FILE` para controlar o texto. O conteúdo `__FAIL__` simula o Whisper fora do ar. Para usar um Whisper real, defina `TRANSCRIBER=whisper` e `WHISPER_BASE_URL`.

**Frontend** (Node 24):

```bash
cd frontend
npm ci
BACKEND_INTERNAL_URL=http://localhost:8080 npm run dev
```

## Testes

```bash
# backend
cd backend && go vet ./... && go test -race ./...

# teste opt-in contra um Whisper real (WAV 16 kHz mono; CONTAINS é opcional)
WHISPER_INTEGRATION_URL=http://localhost:8080 WHISPER_INTEGRATION_WAV=/caminho/audio.wav \
WHISPER_INTEGRATION_CONTAINS="reais" go test ./internal/transcription -run TestWhisperRealIntegration -v

# frontend
cd frontend && npm run lint && npm run typecheck && npm test && npm run build

# E2E (Playwright: build de produção + backend Go real com transcrição mock)
cd frontend && npx playwright install chromium && npm run e2e
```

Os testes E2E cobrem:

- o fluxo login → gravar → venda → editar → cancelar → relatório;
- uso offline com reload e reconexão;
- Whisper indisponível;
- revisão;
- sessão expirada;
- logout com pendências e troca de conta;
- recibo que não reaparece ao trocar de aba.

## Configuração

Todas as variáveis estão documentadas em [`.env.example`](.env.example), que não contém segredos. As principais:

| Variável | Padrão | Descrição |
|---|---|---|
| `APP_ORIGIN` | — | Origem pública única (frontend e `/api`). É obrigatória e deve usar `https` em produção. |
| `JWT_SECRET` | — | Obrigatório, com pelo menos 32 bytes. |
| `SQLITE_PATH` | `/data/cococash.db` | Arquivo do banco, no volume persistente. |
| `TRANSCRIBER` | `whisper` | `whisper` ou `mock` (o mock não é permitido em produção). |
| `WHISPER_THREADS` / `WHISPER_CPUS` / `WHISPER_MEMORY_LIMIT` | `4` / `4.0` / `2g` | Recursos do serviço Whisper. Ajuste após medir a VPS. |
| `MAX_AUDIO_DURATION_SECONDS` | `15` | Duração máxima de cada gravação. |
| `MAX_SALE_CENTS` | `1000000` | Valor máximo por venda (R$ 10.000,00). |

## Operação

- **Deploy (Dokploy), variáveis, usuário inicial, Whisper, rollback:** [`docs/deployment.md`](docs/deployment.md)
- **Backup:** `backend/cmd/backup` gera snapshots consistentes (`VACUUM INTO`) com retenção de 7 dias. O agendamento e a restauração estão descritos em [`docs/deployment.md`](docs/deployment.md) e são feitos por `scripts/backup.sh` e `scripts/restore.sh`. Um backup guardado na mesma VPS **não** serve como recuperação de desastre.
- **API:** [`docs/api.md`](docs/api.md). Não existe `POST /sales`: vendas nascem só da voz ou da resolução de uma revisão.
- **Frontend, sessão e offline:** [`docs/frontend.md`](docs/frontend.md)

## Limites conhecidos

- O áudio pode ser gravado offline, mas **a transcrição acontece no servidor** depois da reconexão. Não há envio com o app fechado.
- “Aceito” significa valor inequívoco segundo as regras, não garantia de que o Whisper ouviu certo. Por isso o valor fica sempre visível e é fácil de corrigir.
- A precisão com a voz real do vendedor, a latência na VPS e a capacidade da VPS para o Whisper **ainda não foram medidas**.
- Integração com a maquininha Ton está **fora do MVP**. O domínio já tem `source` e `external_id` para origens futuras.

## Contribuindo

Os commits seguem [Conventional Commits](https://www.conventionalcommits.org/pt-br/): `tipo(escopo): descrição` (`feat`, `fix`, `docs`, `test`, `build`, `chore`…). Mudanças de requisito devem ser feitas primeiro em `spec.md`.
