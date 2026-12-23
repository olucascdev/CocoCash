# CocoCash — Contrato da API (v1)

> Fonte: `spec.md` §8 e §11, decisões D-01..D-14 de `tasks.md`; v2 (contas, cobrança, admin e fiado) em `docs/tasks-v2.md`. Mantido pelo agente de backend.
> Qualquer mudança de contrato deve ser registrada em `tasks.md` antes.

- Base: mesma origem do frontend; o Next.js repassa `/api/*` ao backend (D-01). O backend serve `/healthz` e `/api/v1/*`.
- JSON UTF-8. Mensagens (`error.message`) em pt-BR, para exibição; **o cliente deve decidir pelo `error.code`**, nunca pela mensagem.
- Valores monetários sempre em **centavos inteiros** (`*_cents`). Nunca float.
- Timestamps em respostas: RFC 3339 **UTC** com milissegundos (`2026-12-14T19:10:00.000Z`).
- Datas de calendário (`date`, `from`, `to`): `YYYY-MM-DD` no fuso do negócio (`America/Sao_Paulo`).
- Vendas nascem de voz/revisão (`POST /voice`) ou de **lançamento manual** (`POST /sales`, D-18): a decisão D-18 do usuário substitui a antiga proibição de cadastro manual avulso (spec §2.2/§8). Ambas são idempotentes pelo UUID gerado no aparelho.

## 1. Autenticação, cookies e CSRF

| Cookie | Conteúdo | HttpOnly | Path | SameSite | Max-Age |
|---|---|---|---|---|---|
| `cc_access` | JWT HS256 (iss=`cococash`, aud=`cococash-api`, sub=user id) | sim | `/api` | Strict | `JWT_ACCESS_TTL` (15 min) |
| `cc_refresh` | token opaco aleatório (servidor guarda só SHA-256) | sim | `/api/v1/auth` | Strict | `REFRESH_TTL` (30 d) |
| `cc_csrf` | token aleatório (double-submit) | **não** (o JS lê) | `/` | Strict | `REFRESH_TTL` |

`Secure` é ligado por `COOKIE_SECURE` (padrão `true`; `false` só em dev HTTP — proibido em produção).

**CSRF (D-03)** — toda requisição que não seja `GET`/`HEAD`/`OPTIONS`:
1. `Origin` deve ser exatamente `APP_ORIGIN` (sem `Origin`, aceita-se `Referer` começando com `APP_ORIGIN/`);
2. header `X-CSRF-Token` igual ao cookie `cc_csrf`.

Exceção: `POST /auth/login` exige somente o item 1 (o cookie ainda não existe). Falha → `403 csrf_failed`.
Login e refresh emitem um `cc_csrf` novo; logout o apaga.

**Rotas protegidas**: sem `cc_access` válido → `401 unauthenticated`. O cliente deve chamar `POST /auth/refresh` **uma vez** (single-flight) e repetir a requisição; se o refresh falhar (`401 refresh_invalid`), pedir login.

Rotação de refresh: cada `POST /auth/refresh` revoga o token apresentado e emite outro. Reapresentar um token já rotacionado:
- **até 30 s** após a rotação (renovação concorrente: duas abas, sync + tela) → `409 refresh_superseded` (`retryable: true`), **sem `Set-Cookie`**: a sessão nova emitida para a outra requisição continua válida. O cliente deve apenas **repetir a requisição original** (os cookies novos já estão no navegador), sem pedir login;
- **depois de 30 s** → `401 refresh_invalid`, cookies apagados e **todas** as sessões do usuário revogadas (suspeita de roubo).

### `POST /api/v1/auth/login`
Corpo: `{ "email": "vendedor@exemplo.com", "password": "..." }` → `200` User

`email` aceita e-mail ou telefone. Com `@` é e-mail; sem `@`, ficam só os dígitos, sai o `55` inicial (quando há 12 ou 13) e valem 10 ou 11. O campo `email` das respostas traz esse login normalizado.
```json
{ "user": { "id": "uuid", "email": "11999998888", "name": "Seu Zé", "role": "client",
  "billing": { "blocked": false, "reason": null, "exempt": false, "due_date": "2027-01-10", "days_until_due": 3,
               "monthly_fee_cents": 5000, "pix_key": "", "whatsapp": "5511999999999" } } }
```
`role`: `client` | `admin`. `billing` é `null` para admin. `reason`: `manual` | `overdue` | `null`. `due_date` e `days_until_due` podem ser `null`. `pix_key` e `whatsapp` vêm de `BILLING_PIX_KEY` e `BILLING_WHATSAPP` (vazio = esconder).

Seta `cc_access`, `cc_refresh`, `cc_csrf`. Erros: `400 invalid_request`, `401 invalid_credentials` (mesma resposta para usuário inexistente e senha errada), `403 csrf_failed`, `429 too_many_attempts` (+ `Retry-After`; 5 falhas por IP+login ou 30 por IP em 15 min; a tentativa é contada antes da verificação e devolvida no sucesso), `503 server_busy` (no máximo 2 verificações de senha simultâneas; espera de 2 s).

### `POST /api/v1/auth/refresh`
Sem corpo. Usa `cc_refresh`. → `200` User (mesmo formato do login) e cookies novos. Erros: `401 refresh_invalid` (cookies apagados), `409 refresh_superseded` (renovação concorrente; cookies intactos; repetir a requisição original), `403 csrf_failed`.

### `POST /api/v1/auth/logout`
Sem corpo. Revoga a sessão de refresh (se houver) e apaga os três cookies. → `204`. Idempotente; não exige access token válido (exige CSRF).

### `GET /api/v1/auth/me`
→ `200` User (mesmo formato do login). Erro: `401 unauthenticated`.

### Papéis, bloqueio e sessão
O usuário é lido do banco a cada requisição autenticada.
- **Bloqueado** = bloqueio manual OU (não isento E hoje > `due_date`), com "hoje" em `APP_TIMEZONE`.
- `403 account_blocked` (`retryable: false`): `POST /voice`, `POST /voice/:id/resolve`, `POST /sales`, `PATCH /sales/:id`, `POST /sales/:id/cancel`, `POST /fiado/debtors`, `POST /fiado/receipts`, `POST /fiado/receipts/:id/cancel`. Leituras e `discard` continuam liberados. **O aparelho mantém o item na fila** e reenvia após o desbloqueio.
- `403 forbidden`: cliente em rota de admin, ou admin em rota de cliente (vendas, voz, relatórios, fiado).
- O JWT leva `session_epoch` (ausente = 0). Diferente do banco (senha trocada) → `401 unauthenticated`, e os refresh tokens são revogados.

## 2. Objetos

### Sale
```json
{
  "id": "c775b5d0-b885-49e4-96da-a7757a0a5a80",
  "amount_cents": 1500,
  "source": "voice",
  "external_id": null,
  "status": "completed",
  "sold_at": "2026-12-14T19:10:00.000Z",
  "transcription": "vendi quinze reais",
  "created_at": "2026-12-14T19:10:03.120Z",
  "updated_at": "2026-12-14T19:10:03.120Z",
  "canceled_at": null
}
```
`status`: `completed` | `canceled`. `source`: `voice` | `manual` (D-18). `transcription` é `null` em vendas manuais. `external_id`: na venda manual é o `operation_id` do aparelho; `null` na voz (a ligação fica em `VoiceOperation`).

### VoiceOperation
```json
{
  "operation_id": "35df5ba0-3aaa-4bfb-b03b-d5849e918d3d",
  "status": "accepted",
  "transcription": "vendi quinze reais",
  "reason": null,
  "sold_at": "2026-12-14T19:10:00.000Z",
  "created_at": "2026-12-14T19:10:03.120Z",
  "updated_at": "2026-12-14T19:10:03.120Z",
  "sale": { "...": "Sale (estado ATUAL) ou null" }
}
```
`status`: `accepted` (tem `sale`) | `needs_review` (`sale: null`, `reason` preenchido) | `discarded` (`sale: null`).
`sale` reflete o estado atual: se a venda foi editada/cancelada depois, o reenvio devolve o valor editado / `status: canceled` — nunca reverte.

Códigos de `reason` (revisão): `no_speech`, `amount_missing`, `ambiguous_total_or_unit`, `alternative_values`, `multiple_values`, `approximate_value`, `unsupported_payment_flow`, `unsupported_command`, `negation`, `invalid_amount`, `amount_out_of_range`. Tratar código desconhecido como genérico (“não entendi o valor”).

## 3. Voz

### `POST /api/v1/voice` — multipart/form-data
| Campo | Regra |
|---|---|
| `operation_id` | UUID gerado no cliente ao iniciar a gravação; reenvios usam **o mesmo** |
| `sold_at` | RFC 3339 com offset (instante da captura). Futuro > 10 min ou passado > 90 dias → `422 invalid_sold_at` (D-11) |
| `audio` | arquivo com `Content-Type` da parte em: `audio/webm`, `video/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`, `audio/wave`, `audio/x-wav` (parâmetros como `;codecs=opus` são ignorados). Máx. `MAX_AUDIO_BYTES` (10 MiB) e `MAX_AUDIO_DURATION_SECONDS` (15 s). O backend normaliza para WAV 16 kHz mono via FFmpeg (timeout 30 s) |

Respostas:
- `201` VoiceOperation — operação criada (`accepted` **ou** `needs_review`) (D-12).
- `200` VoiceOperation — `operation_id` já conhecido para este usuário (reenvio idempotente; o áudio não é reprocessado). Inclui `discarded`.
- O cliente só remove o áudio da outbox ao receber 200/201 com `operation_id` igual ao enviado.

Erros:
| HTTP | code | retryable | Quando |
|---|---|---|---|
| 400 | `invalid_request` | não | multipart malformado / campo ausente |
| 400 | `invalid_operation_id` | não | UUID inválido |
| 415 | `unsupported_media_type` | não | requisição não é `multipart/form-data` |
| 400 | `audio_missing` | não | sem arquivo `audio` |
| 409 | `operation_conflict` | não | UUID pertence a outra conta (nenhum dado revelado) |
| 413 | `audio_too_large` | não | acima de `MAX_AUDIO_BYTES` |
| 415 | `unsupported_media_type` | não | tipo de arquivo não aceito |
| 422 | `invalid_sold_at` | não | ver D-11 |
| 422 | `audio_empty` | não | arquivo vazio |
| 422 | `audio_invalid` | não | áudio corrompido/ilegível |
| 422 | `audio_too_long`, `invalid_login`, `due_date_required`, `invalid_payment`, `amount_exceeds_debt` | não | acima da duração máxima |
| 503 | `server_busy` | sim | fila de transcrição cheia; header `Retry-After` (s) |
| 503 | `transcription_unavailable` | sim | Whisper indisponível/resposta inválida; `Retry-After` |
| 504 | `transcription_timeout` | sim | Whisper excedeu o tempo; reenviar o mesmo UUID é seguro |

Ordem de validação: multipart → `operation_id` → reenvio (se o UUID já existe para a conta, devolve `200` sem validar o resto nem reprocessar) → `sold_at` → áudio → fila → transcrição.

Silêncio/nenhuma fala detectada **não é erro**: vira `needs_review` com `reason: no_speech`. Falha do Whisper nunca cria venda nem revisão.

### `GET /api/v1/voice/reviews`
→ `200 { "items": [VoiceOperation, ...] }` — somente `needs_review` do usuário, mais recentes primeiro (até 200).

### `GET /api/v1/voice/:id`
→ `200` VoiceOperation. `404 not_found` se não existir **ou** for de outra conta. Use após timeout com resultado desconhecido.

### `POST /api/v1/voice/:id/resolve`
Corpo `{ "amount_cents": 1500 }` (inteiro 1..`MAX_SALE_CENTS`).
- `201` VoiceOperation `accepted` com a venda criada (usa `sold_at` e transcrição da gravação).
- `200` VoiceOperation se já estava `accepted` (idempotente; o valor enviado é ignorado — para corrigir, use `PATCH /sales/:id`).
- Erros: `404 not_found`, `409 operation_discarded`, `422 invalid_amount`, `400 invalid_request`.

### `POST /api/v1/voice/:id/discard`
Sem corpo. → `200` VoiceOperation `discarded` (idempotente). Erros: `404 not_found`, `409 operation_already_accepted` (já virou venda: use `POST /sales/:id/cancel`).

## 4. Vendas

### `GET /api/v1/sales`
Query (todos opcionais):
| Param | Regra |
|---|---|
| `from` | `YYYY-MM-DD` local, inclusivo (00:00 local) |
| `to` | `YYYY-MM-DD` local, **inclusivo** (até 00:00 do dia seguinte, exclusivo) |
| `status` | `completed` \| `canceled` (omitido = ambos) |
| `limit` | 1..200, padrão 50 |
| `cursor` | valor opaco de `next_cursor` |

Ordem: `sold_at` desc, depois `id` desc. → `200`
```json
{ "items": [Sale, ...], "next_cursor": "opaco ou null" }
```
Erros: `400 invalid_date`, `400 invalid_cursor`, `400 invalid_request` (status/limit).

### `POST /api/v1/sales` — lançamento manual (D-18)
Autenticado e com CSRF (como toda mutação). Corpo JSON:
```json
{ "operation_id": "UUID gerado no aparelho", "sold_at": "2026-12-14T16:10:00-03:00", "amount_cents": 1500 }
```
- `201 { "sale": Sale }` na criação (`source: "manual"`, `external_id` = `operation_id`, `transcription: null`).
- `200 { "sale": Sale }` no **reenvio** do mesmo `operation_id` (resposta perdida, fila offline, duas abas): devolve a venda no estado **ATUAL** — editada ou cancelada continua assim; nunca é revertida.
- Mesmo `operation_id` com **valor ou `sold_at` diferentes** → `200` com a venda existente, **sem alterá-la**: vale o primeiro envio gravado; correção é por `PATCH /sales/:id`. O reenvio é reconhecido antes de revalidar `sold_at`/valor, então um reenvio tardio (dias offline) não vira erro.
- Idempotência garantida por `UNIQUE(user_id, source, external_id)`: envios simultâneos do mesmo UUID geram 1 venda (um `201`, demais `200`). O UUID é por conta: o mesmo UUID em outra conta é outra venda, nunca a do outro usuário.
- Erros: `400 invalid_request` (JSON inválido, `amount_cents` ausente/não inteiro), `400 invalid_operation_id`, `422 invalid_amount` (fora de `1..MAX_SALE_CENTS`), `422 invalid_sold_at` (regras D-11), `401`, `403 csrf_failed`.
- Cliente: o item entra na mesma outbox da voz (`kind: "manual"`); terminal = resposta `200/201` com `sale.external_id` igual ao `operation_id`.

### `GET /api/v1/sales/manual/:operation_id` → `200 { "sale": Sale }`
Venda manual **desta conta** criada com esse `operation_id`, no estado atual; `404 not_found` se não existe (ou UUID inválido). Usado para conciliar antes de descartar um lançamento local cujo envio teve resultado desconhecido (mesma regra da voz: só a venda com `external_id` igual concilia; 404 não prova ausência enquanto um envio pode estar em curso).

### `GET /api/v1/sales/:id` → `200 { "sale": Sale }`; `404 not_found` (inexistente ou de outra conta).

### `PATCH /api/v1/sales/:id`
Corpo `{ "amount_cents": 1000 }` → `200 { "sale": Sale }`. Preserva `sold_at` e `transcription`.
Erros: `404 not_found`, `409 sale_canceled`, `422 invalid_amount`.

### `POST /api/v1/sales/:id/cancel`
Sem corpo → `200 { "sale": Sale }` com `status: canceled`. Idempotente. Erro: `404 not_found`.

## 5. Relatórios

Somente vendas `completed`. Intervalos semiabertos `[start, end)` calculados em `America/Sao_Paulo` (dia: 00:00→00:00; semana: segunda→segunda; mês: dia 1→dia 1). Ticket médio = `(total + count/2) / count` (arredondamento half-up em centavos); 0 vendas → 0 (D-05).

### `GET /api/v1/reports?period=day|week|month&date=YYYY-MM-DD`
`date` é a âncora local (padrão: hoje). → `200`
```json
{
  "period": "week",
  "date": "2026-12-14",
  "timezone": "America/Sao_Paulo",
  "start": "2026-12-14T03:00:00.000Z",
  "end": "2026-12-21T03:00:00.000Z",
  "start_local": "2026-12-14",
  "end_local": "2026-12-21",
  "total_cents": 5000,
  "sales_count": 3,
  "average_ticket_cents": 1667,
  "series": [
    { "start": "2026-12-14T03:00:00.000Z", "label": "2026-12-14", "total_cents": 5000, "sales_count": 3 }
  ]
}
```
- `series`: dia → 24 buckets por hora (`label` `"00"`..`"23"`); semana → 7 buckets por dia; mês → 1 bucket por dia (`label` `YYYY-MM-DD`). Buckets vazios aparecem com zeros.
- `end_local` é exclusivo (primeiro dia fora do período).
- Erros: `400 invalid_period`, `400 invalid_date`.

### `GET /api/v1/reports/summary`
Os três períodos correntes calculados com o **mesmo instante** de referência. → `200`
```json
{
  "generated_at": "2026-12-14T19:20:00.000Z",
  "timezone": "America/Sao_Paulo",
  "today": "2026-12-14",
  "day":   { "start": "...", "end": "...", "total_cents": 3500, "sales_count": 2, "average_ticket_cents": 1750 },
  "week":  { "start": "...", "end": "...", "total_cents": 12500, "sales_count": 9, "average_ticket_cents": 1389 },
  "month": { "start": "...", "end": "...", "total_cents": 43500, "sales_count": 30, "average_ticket_cents": 1450 },
  "recent_sales": [Sale, ...],
  "pending_reviews_count": 1
}
```
`recent_sales`: até 10 vendas mais recentes (`completed` e `canceled`, por `sold_at` desc). Revisões pendentes **não** entram nos totais.

## 5.1 Fiado

- `POST /sales` aceita `debtor_name` opcional (1 a 60 caracteres). O servidor acha ou cria o devedor pela chave (minúsculas, espaços colapsados), na mesma transação.
- `Sale` ganha `debtor: { id, name } | null`.
- `GET /fiado` → `{ total_cents, debtors: [{ id, name, balance_cents, last_sale_at }] }` (inclui saldo zero; maior saldo primeiro).
- `GET /fiado/:debtor_id` → `{ debtor, entries: [{ type: "sale"|"receipt", id, amount_cents, at, status }] }`, mais novo primeiro.
- `POST /fiado/debtors` `{ name }` → `201 { debtor, created: true }`: cadastra o cliente sem venda. Nome já existente (ignora maiúsculas e espaços repetidos): `200 { debtor, created: false }`, com o nome original e o saldo, sem alterar nada. Nome vazio ou com mais de 60 caracteres: `invalid_request`. Conta bloqueada: `403 account_blocked`. Exige CSRF.
- `POST /fiado/receipts` `{ operation_id, debtor_name, amount_cents, received_at }` → `201 { receipt, debtor }`; reenvio `200`. Nome inexistente: `404 not_found`. Acima do saldo: `422 amount_exceeds_debt`. `received_at` segue a validação de `sold_at`.
- `GET /fiado/receipts/:operation_id` → `{ receipt }`. `POST /fiado/receipts/:id/cancel` → `{ receipt, debtor }`.
- `Receipt`: `{ id, operation_id, debtor_id, amount_cents, received_at, canceled_at }`.
- Saldo = vendas `completed` do devedor menos recebimentos válidos; negativo aparece como 0.
- `GET /reports` e `/reports/summary` ganham `receivable_cents`. O fiado já conta como venda no dia; receber não soma de novo.

## 5.2 Despesas e cocos

Regime de caixa: a despesa conta inteira no dia em que foi paga. `spent_on` e `date` são `YYYY-MM-DD` no fuso do negócio, com os mesmos limites de `sold_at` (nada no futuro, até 90 dias atrás).

`Expense`: `{ id, operation_id, category, amount_cents, quantity, note, spent_on, canceled_at, created_at }`. `category`: um dos ids do app (`coco`, `garrafas`, `sacolas`, `limpeza`, `cafe_da_manha`, `refeicao`, `cigarro`, `outros`) ou o nome digitado pelo vendedor, de 1 a 40 caracteres, sem cadastro. `quantity` (1..1000000) é obrigatória em `coco` e opcional nas demais. `note` até 120 caracteres.

| Rota | Corpo / resposta |
|---|---|
| `GET /expenses?period=day\|week\|month&date=` | `{ period, date, start_local, end_local, total_cents, by_category: [{ category, total_cents, quantity }], items: [Expense], last_count }`. `items` inclui canceladas |
| `POST /expenses` | `{ operation_id, category, amount_cents, quantity?, note?, spent_on }` → `201 { expense }`; reenvio `200` |
| `GET /expenses/operation/:operation_id` | `{ expense }` |
| `PATCH /expenses/:id` | todos os campos editáveis (substitui) → `{ expense }`; cancelada: `409 expense_canceled` |
| `POST /expenses/:id/cancel` | `{ expense }`; idempotente |
| `PUT /coconuts/count` | `{ date, remaining }` → `{ count }`; repetir o dia substitui |

Erros: `400 invalid_request`, `400 invalid_date`, `422 invalid_amount`, `422 invalid_quantity`, `404 not_found`. Escritas respondem `403 account_blocked` com a conta bloqueada.

`GET /reports` ganha `expenses_cents`, `net_cents` (vendas menos despesas, pode ser negativo), `expenses_by_category` e `coconuts`; `GET /reports/summary` ganha `expenses_cents` e `net_cents` em `day`, `week` e `month`.

`coconuts` é `null` sem compra nem contagem no período. Campos: `{ bought, cost_cents, basis, used, remaining, sales_cents, average_cents, from, to, mismatch }`.
- `basis: "count"`: `used` = sobra anterior + comprados − sobra atual. A sobra anterior é a última contagem antes do período; sem ela, o controle começa na primeira compra (partindo de zero) ou na primeira contagem, o que vier antes.
- `basis: "purchase"`: sem contagem que sirva, `used` = cocos comprados no período.
- `average_cents` = vendas de `from` a `to` (inclusivos) ÷ `used`, half-up; 0 se `used` = 0. Entram todas as vendas do intervalo, e cocos perdidos ou dados contam como usados.
- `mismatch`: sobraram mais cocos do que havia (compra não lançada); vale a conta por compra.

## 5.3 Admin

`/api/v1/admin/*` exige `role: "admin"` (verificado no servidor) e CSRF nas mutações. Só alcança contas `client` (id de admin = `404`). Nenhuma rota expõe vendas. Não há exclusão.

`Client`: `{ id, login, name, phone, city, monthly_fee_cents, due_date, billing_exempt, blocked, reason, last_seen_at, created_at }` (`phone`, `city`, `due_date`, `reason`, `last_seen_at` podem ser `null`).
`Payment`: `{ id, amount_cents, months, paid_at, covers_until, canceled_at, note, created_at }`.

| Rota | Corpo / resposta |
|---|---|
| `GET /admin/overview` | `{ clients_total, clients_active, clients_blocked, recurring_cents, due_this_month_cents, received_this_month_cents, overdue: [Client], due_soon: [Client] }` |
| `GET /admin/clients` | `{ items: [Client] }`, por nome |
| `POST /admin/clients` | `{ login, name, phone?, city?, monthly_fee_cents, billing_exempt, due_date?, payment? }` → `201 { client, password }` |
| `GET /admin/clients/:id` | `{ client, payments: [Payment] }` (mais novo primeiro, cancelados incluídos) |
| `PATCH /admin/clients/:id` | `login`, `name`, `phone`, `city`, `monthly_fee_cents`, `billing_exempt`, `due_date` (só os presentes) → `{ client }` |
| `POST /admin/clients/:id/block` e `/unblock` | → `{ client }` |
| `POST /admin/clients/:id/password` | → `{ password }`; encerra as sessões |
| `POST /admin/clients/:id/payments` | `{ id, months, amount_cents, paid_at?, note? }` → `201 { payment, client }`; mesmo `id` → `200` sem duplicar |
| `POST /admin/payments/:id/cancel` | → `{ payment, client }`; idempotente |
| `GET /admin/due-preview?months=&paid_at=&client_id=&due_date=` | → `{ due_date }`; `client_id` para cliente existente, `due_date` opcional na criação |

- `months` 1..60; `paid_at` `YYYY-MM-DD`, padrão hoje, nunca futuro. No `payment` do cadastro o `id` é opcional.
- **Vencimento**: parte da base (último `due_date` definido à mão, ou a data do primeiro pagamento) e percorre os pagamentos válidos posteriores, na ordem de registro. `paid_at` ≤ vencimento soma a partir do vencimento; senão, a partir de `paid_at`. O dia âncora é mantido (31/jan + 1 = 28/fev, + 1 = 31/mar). Cancelar refaz o percurso. Pagamento não remove bloqueio manual.
- `recurring_cents`: mensalidades dos ativos não isentos. `due_this_month_cents`: não isentos que vencem no mês. `received_this_month_cents`: pagamentos válidos com `paid_at` no mês. `overdue`: não isentos vencidos. `due_soon`: vence de hoje até 7 dias.
- A senha gerada (`xxxx-xxxx-xxxx`) aparece uma única vez.
- Erros: `404 not_found`, `409 login_taken`, `409 operation_conflict` (id de pagamento de outra conta), `422 invalid_login`, `422 due_date_required`, `422 invalid_payment`, `400 invalid_date`, `400 invalid_request`.

## 6. Saúde

`GET /healthz` → `200 {"status":"ok"}` (verifica o processo e um `SELECT 1` no SQLite; não verifica o Whisper; sem detalhes internos). Banco inacessível → `503 {"status":"unavailable"}`.

## 7. Erros

Envelope único:
```json
{ "error": { "code": "transcription_unavailable", "message": "Não foi possível processar o áudio agora.", "retryable": true } }
```
`429` e `503` incluem `Retry-After` (segundos). Nunca há stack trace, caminhos ou detalhes internos.

| HTTP | code | retryable |
|---|---|---|
| 400 | `invalid_request`, `invalid_operation_id`, `invalid_cursor`, `invalid_date`, `invalid_period`, `audio_missing` | não |
| 401 | `unauthenticated`, `invalid_credentials`, `refresh_invalid` | não |
| 403 | `csrf_failed`, `forbidden`, `account_blocked` | não |
| 404 | `not_found` | não |
| 405 | `method_not_allowed` | não |
| 409 | `operation_conflict`, `sale_canceled`, `operation_discarded`, `operation_already_accepted`, `login_taken` | não |
| 409 | `refresh_superseded` | **sim** (repetir a requisição original, sem novo refresh) |
| 413 | `audio_too_large`, `request_too_large` | não |
| 415 | `unsupported_media_type` | não |
| 409 | `expense_canceled` | não |
| 422 | `invalid_quantity` | não |
| 422 | `invalid_amount`, `invalid_sold_at`, `audio_empty`, `audio_invalid`, `audio_too_long` | não |
| 429 | `too_many_attempts` | sim (após `Retry-After`) |
| 500 | `internal_error` | sim |
| 503 | `server_busy`, `transcription_unavailable`, `unavailable` | sim |
| 504 | `transcription_timeout` | sim |

Corpo JSON acima de 16 KiB → `413 request_too_large`.

## 8. Execução local

```bash
cd backend
export APP_ENV=development APP_ORIGIN=http://localhost:3000 APP_PORT=8080 \
  SQLITE_PATH=./data/dev.db COOKIE_SECURE=false TRANSCRIBER=mock \
  JWT_SECRET="$(openssl rand -base64 48)"
# criar usuário (senha lida do stdin; mínimo 10 caracteres; nunca na linha de comando)
printf '%s\n' 'senha-de-teste-123' | go run ./cmd/admin create-user --email vendedor@example.com --name "Vendedor"
go run ./cmd/api
```
`--email` aceita e-mail ou telefone. `--role admin` cria o administrador (só o primeiro). `set-password` encerra as sessões. `BILLING_PIX_KEY` e `BILLING_WHATSAPP` são opcionais.
Transcrição mock (D-08): texto de `MOCK_TRANSCRIPT_FILE` (relido a cada requisição) ou `"quinze reais"`; conteúdo `__FAIL__` simula Whisper indisponível.
