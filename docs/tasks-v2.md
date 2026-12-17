# CocoCash v2: contrato e tasks

Origem: `docs/plano-v2.md`. Este arquivo basta para trabalhar; não é preciso reler `spec.md` nem `tasks.md`.

## Regras para todos
- Branch `v2`, mesma pasta para todos. **Nunca** `git push`, trocar de branch, `stash`, `reset` ou `git add -A`. Commit só dos seus arquivos: `git commit -m "..." -- <caminhos>` (arquivo novo: `git add <caminho>` antes).
- Só edite arquivos da sua área. Precisa de algo de outra área: peça ao Head.
- `backend/migrations/0002_v2.sql` está pronta e é do Head. Migrations só adicionam; nada de apagar vendas.
- Não mexer em containers, volumes ou `.env` existentes. Testar com banco temporário.
- Testes junto com a task, focados no risco: regra de negócio, permissão, idempotência.
- Ao terminar, responder ao Head em até 10 linhas: commits, testes executados com resultado real, pendências.

## Contrato
Tudo em `/api/v1`, com o envelope de erro, cookies e CSRF atuais (`docs/api.md`).

### Conta
- Login: o campo `email` aceita e-mail ou telefone. Com `@` é e-mail. Sem `@`: só dígitos, remove o `55` inicial se houver 12 ou 13 dígitos, válido com 10 ou 11. Fica na coluna `email`. A chave do limitador usa o valor normalizado.
- `login`, `refresh` e `me` devolvem:
```json
{ "user": { "id": "", "email": "", "name": "", "role": "client",
  "billing": { "blocked": false, "reason": null, "exempt": false, "due_date": "2027-01-10", "days_until_due": 3,
               "monthly_fee_cents": 5000, "pix_key": "", "whatsapp": "5511999999999" } } }
```
  `billing` é `null` para admin. `reason`: `manual` | `overdue` | null. `due_date` e `days_until_due` podem ser null. Pix e WhatsApp vêm de `BILLING_PIX_KEY` e `BILLING_WHATSAPP` (opcionais, vazio = a tela esconde).
- Bloqueado = `blocked_at` preenchido OU (não isento E hoje > `due_date`), com "hoje" em `APP_TIMEZONE`, lido do banco a cada requisição.
- `403 account_blocked` (`retryable: false`) em: `POST /voice`, `POST /voice/:id/resolve`, `POST /sales`, `PATCH /sales/:id`, `POST /sales/:id/cancel`, `POST /fiado/receipts`, `POST /fiado/receipts/:id/cancel`. Leituras e `discard` continuam liberados. **O aparelho mantém o item na fila** e reenvia após o desbloqueio.
- `403 forbidden`: cliente em rota de admin, ou admin em rota de cliente (vendas, voz, relatórios, fiado).
- JWT leva `session_epoch` (ausente = 0, para não derrubar sessões atuais); diferente do banco = `401 unauthenticated`.

### Admin (`/admin/*`, exige `role='admin'` no servidor)
`Client`: `{ id, login, name, phone, city, monthly_fee_cents, due_date, billing_exempt, blocked, reason, last_seen_at, created_at }`

| Rota | Corpo / resposta |
|---|---|
| `GET /admin/overview` | `{ clients_total, clients_active, clients_blocked, recurring_cents, due_this_month_cents, received_this_month_cents, overdue: [Client], due_soon: [Client] }` |
| `GET /admin/clients` | `{ items: [Client] }` |
| `POST /admin/clients` | `{ login, name, phone?, city?, monthly_fee_cents, billing_exempt, due_date?, payment? }` → 201 `{ client, password }` |
| `GET /admin/clients/:id` | `{ client, payments: [Payment] }` (mais novo primeiro, cancelados incluídos) |
| `PATCH /admin/clients/:id` | campos parciais de cadastro → `{ client }` |
| `POST /admin/clients/:id/block` e `/unblock` | → `{ client }` |
| `POST /admin/clients/:id/password` | → `{ password }`; revoga os refresh tokens e incrementa `session_epoch` |
| `POST /admin/clients/:id/payments` | `{ id, months, amount_cents, paid_at?, note? }` → 201 `{ payment, client }`; mesmo `id` → 200 sem duplicar |
| `POST /admin/payments/:id/cancel` | → `{ payment, client }`; idempotente |
| `GET /admin/due-preview?months=&paid_at=&client_id=&due_date=` | → `{ due_date }`; `client_id` para cliente existente, `due_date` opcional na criação |

- `Payment`: `{ id, amount_cents, months, paid_at, covers_until, canceled_at, note, created_at }`. `paid_at` é `YYYY-MM-DD`, padrão hoje, nunca futuro.
- Vencimento: percorrer os pagamentos válidos com `seq > due_base_seq`, a partir de `due_base_date`. Se `paid_at` <= vencimento, soma a partir do vencimento; senão, a partir de `paid_at`. Manter o dia âncora: 31/jan + 1 = 28/fev, + 1 = 31/mar. Cancelar refaz o percurso e atualiza `covers_until` dos demais. Editar `due_date` à mão grava nova base. Tudo em uma transação.
- Não isento precisa terminar com `due_date` (senão `422 due_date_required`). Login repetido: `409 login_taken`. Pagamento não remove bloqueio manual.
- `recurring_cents`: ativos não isentos. `due_this_month_cents`: mensalidade dos não isentos que vencem no mês corrente. `received_this_month_cents`: pagamentos válidos com `paid_at` no mês. `due_soon`: vence de hoje até 7 dias.
- Rotas por id só alcançam `role='client'`; admin alheio = 404. Nenhuma rota admin expõe vendas. Não existe exclusão.
- Senha gerada: `xxxx-xxxx-xxxx`, `crypto/rand`, sem caracteres parecidos (0/o, 1/l/i). Aparece uma única vez e nunca em log.

### Fiado
- `POST /sales` aceita `debtor_name` opcional (1 a 60 caracteres). O servidor acha ou cria o devedor pela chave (minúsculas, espaços colapsados), na mesma transação. Reenvio idempotente continua igual.
- `Sale` ganha `debtor: { id, name } | null`.
- `GET /fiado` → `{ total_cents, debtors: [{ id, name, balance_cents, last_sale_at }] }` (inclui saldo zero, para sugerir nomes; maior saldo primeiro).
- `GET /fiado/:debtor_id` → `{ debtor, entries: [{ type: "sale"|"receipt", id, amount_cents, at, status }] }`, mais novo primeiro.
- `POST /fiado/receipts` `{ operation_id, debtor_name, amount_cents, received_at }` → 201 `{ receipt, debtor }`; reenvio 200. Nome inexistente: `404 not_found`. Acima do saldo: `422 amount_exceeds_debt`. `received_at` segue a validação de `sold_at`.
- `GET /fiado/receipts/:operation_id` → `{ receipt }`. `POST /fiado/receipts/:id/cancel` → `{ receipt, debtor }`.
- `Receipt`: `{ id, operation_id, debtor_id, amount_cents, received_at, canceled_at }`.
- Saldo = vendas `completed` do devedor menos recebimentos válidos. Negativo (venda editada ou cancelada depois) aparece como 0.
- `GET /reports` e `/reports/summary` ganham `receivable_cents` (total atual). O fiado já conta como venda no dia; receber não soma de novo.

## Tasks

### Claude Code (backend: auth, cobrança, admin)
Área: `internal/auth`, `internal/billing` e `internal/admin` (novos), `internal/config`, `cmd/`, e em `internal/httpapi`: `auth_handlers`, `middleware`, `server`, `errors`, `admin_handlers`.
- [x] **A1** Primeiro e em commit próprio, pois destrava o Codex: `authenticate` carrega o usuário do banco (role, bloqueio, epoch) e atualiza `last_seen_at` no máximo a cada 5 min; `requireClient`, `requireActive`, `requireAdmin` nas rotas; chamada a `s.registerFiado(p)` com função vazia em `fiado_handlers.go` (depois é do Codex).
- [x] **A2** Login por telefone; tentativa contada antes do Argon2 e devolvida no sucesso; no máximo 2 verificações simultâneas (espera curta, depois `503 server_busy`); `create-user --role admin`, que só cria o primeiro admin; `set-password` encerra as sessões.
- [x] **A3** Cobrança: bloqueio, pagamentos, cancelamento, recálculo. Testes de fim de mês, adiantado, vencido, cancelamento no meio, edição manual.
- [x] **A4** Rotas admin. Testes: cliente recebe 403 em todas, reenvio de pagamento, senha nova derruba a sessão.
- [ ] **A5** Teste de isolamento entre dois clientes em todas as rotas, fiado incluído quando existir. Atualizar `docs/api.md`.

### Codex (backend: infra, áudio, fiado)
Área: `internal/transcription`, `internal/voice`, `internal/sales`, `internal/reports`, `internal/fiado` (novo), e em `internal/httpapi`: `voice_handlers`, `sales_handlers`, `reports_handlers`, `fiado_handlers`; `docker-compose.yml`, `.env.example`, `scripts/`, `docs/deployment.md`.
- [x] **B1** FFmpeg: `-protocol_whitelist file`, lista de formatos igual à de `AllowedMIME`, sem vídeo nem legendas; testar com áudio real de cada formato e com playlist HLS/concat recusada.
- [ ] **B2** Um envio de áudio em processamento por usuário, e poucos na espera; excedente `503 server_busy` (o app já reenvia).
- [ ] **B3** Compose: limite de memória do backend (considerar Argon2 e FFmpeg), variáveis `BILLING_*`. Scripts: cópia do backup para fora da VPS (rclone ou rsync, configurável), teste de restauração, e comparação somente leitura de quantidade e soma das vendas por usuário e status. Script de medição do Whisper com N envios simultâneos. Documentar em `docs/deployment.md`, incluindo conferir a porta 3000 e o cron.
- [ ] **B4** (passou para o Claude Code, junto com `internal/sales`, `internal/reports`, `internal/fiado` e os handlers de vendas, relatórios e fiado; Codex NÃO faz) Depois do A1: fiado completo e `receivable_cents`. Testes: idempotência, dois recebimentos concorrentes sem passar do saldo, isolamento, totais sem dupla contagem.
- [ ] **B5** Teste da 0002 sobre um banco 0001 com dados: vendas idênticas antes e depois, contas antigas isentas e `client`. Rodar `govulncheck ./...`.

### front (`frontend/**`)
- [ ] **F1** Início: botão grande "Digitar valor" no centro, fundo `--color-lime-soft`, texto e ícone `--color-on-lime`, nunca branco; microfone menor abaixo, "Falar valor". Voz, revisão e offline como hoje.
- [ ] **F2** Conta: login "E-mail ou telefone"; tipos novos; `account_blocked` mantém o item na fila, sem descartar nem repetir em laço, e retoma quando `me` voltar desbloqueado; aviso de bloqueio com copiar Pix e botão WhatsApp; aviso quando `days_until_due` for de 0 a 3; ações de escrita desabilitadas. Perfil offline antigo, sem `role` ou `billing`, continua funcionando.
- [ ] **F3** Painel admin conforme `docs/plano-v2.md` Fase 4: com `role='admin'` o app abre o painel. Mobile first, barra lateral no desktop. Pagamento com 1, 3, 6 ou outra quantidade, valor preenchido e editável, novo vencimento antes de confirmar. Senha mostrada uma vez, com copiar. Dados do admin e senha nunca em IndexedDB nem no cache do service worker.
- [ ] **F4** Fiado conforme Fase 5: "Recebido" grande e "Fiado" menor após o valor; nomes sugeridos; quarta aba; "Recebi" tudo ou parte; linha "R$ X no fiado" no Início; etiqueta "Fiado · nome"; a receber nos relatórios. Recebimento usa a mesma fila offline (novo `kind`; itens antigos seguem válidos).
- [ ] **F5** HSTS e CSP. Sem nonce, pois o service worker guarda o HTML: `'unsafe-inline'` só onde o Next exigir, e `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`. Testar gravação, offline e service worker no build de produção.
- [ ] **F6** Vitest e E2E das telas novas; E2E antigos ajustados.

### Revisão cruzada (só leitura; quem escreveu corrige)
- [ ] **R1** Codex revisa A1 a A5 e B4.
- [ ] **R2** Claude Code revisa B1, B2, B3 e B5.
- [ ] **R3** Front: Codex revisa F2 e F5 (fila, segurança); Claude Code revisa F3 e F4.
- [ ] **R4** Head: integração, segurança e resumo final.

### Só o usuário, em produção
- [ ] Backup atual, cópia fora da VPS e restauração testada.
- [ ] No celular do cliente: enviar pendências e resolver revisões.
- [ ] Porta 3000 fechada para a internet; cron do backup; medição do Whisper na VPS.
- [ ] Definir `BILLING_PIX_KEY` e `BILLING_WHATSAPP`; criar o admin por CLI com senha longa e única.
- [ ] Conferir se o Dokploy publica sozinho antes do merge na `main`.
