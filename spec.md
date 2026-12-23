# CocoCash — Especificação técnica e funcional do MVP

> Status: proposta para implementação · Versão: 1.0 · Idioma: pt-BR
>
> CocoCash é um nome provisório. Este documento define o escopo do produto, as restrições técnicas e os critérios de aceite; não pressupõe que o código ou a infraestrutura já tenham sido validados.

## 1. Contexto e objetivo

CocoCash é um PWA mobile-first para um vendedor de água de coco. Atualmente não há integração confirmada com a maquininha Ton. O vendedor deve conseguir registrar o faturamento falando o valor da venda, sem preencher formulários, selecionar produtos ou utilizar um sistema de PDV tradicional.

Exemplo: após vender uma água de coco por R$ 15,00, o vendedor abre o aplicativo, toca no microfone, fala “quinze reais” e encerra a gravação. O sistema transcreve, interpreta o valor, registra a venda e atualiza os totais automaticamente.

**Princípio de produto: abrir → falar → registrar.** O fluxo principal deve funcionar com poucas interações, inclusive em ambientes externos, com ruído e conexão móvel instável.

### 1.1 Usuário inicial

- Um único vendedor, com conta criada pelo administrador/desenvolvedor.
- Usuário com pouca familiaridade com sistemas de gestão; priorizar legibilidade, botões grandes e feedback claro.
- Uso prioritário em celular, possivelmente instalado na tela inicial como PWA.
- Idioma pt-BR, moeda BRL e fuso `America/Sao_Paulo`.

### 1.2 Objetivos mensuráveis

- Registrar uma venda válida por voz sem confirmação intermediária obrigatória.
- Corrigir rapidamente um valor incorreto, inclusive após o registro.
- Não perder nem duplicar vendas em caso de reconexão, reenvio ou falhas de rede.
- Permitir gravação offline após o primeiro acesso online bem-sucedido.
- Apresentar totais corretos para dia, semana e mês.
- Não contratar APIs pagas para transcrição ou interpretação. A solução deve reaproveitar a VPS existente, condicionada à sua capacidade.

## 2. Escopo

### 2.1 Dentro do MVP

- Login privado e sessão persistente com JWT e refresh token.
- PWA instalável, com interface mobile-first.
- Gravação de áudio iniciada e encerrada pelo vendedor.
- Integração com o serviço Whisper.cpp existente na VPS.
- Interpretação flexível e determinística de valores monetários em português.
- Registro automático quando o valor for suficientemente inequívoco; feedback com opção de editar/desfazer.
- Revisão e correção de áudios sem valor identificável ou ambíguos.
- Histórico de vendas, edição de valor e cancelamento lógico.
- Dashboard e relatórios por dia, semana e mês, inclusive consulta a períodos anteriores.
- Fila local de áudios offline e reenvio automático quando houver conexão e autenticação válida.
- Persistência SQLite, migrations, backups e documentação de deploy.
- Modelo de domínio preparado para futuras origens de vendas, como Ton.

### 2.2 Fora do MVP

- Cadastro manual avulso de vendas (a edição de vendas e a resolução de uma gravação já iniciada são permitidas).
- Cadastro de produtos, estoque, clientes, lucro contábil, fluxo de caixa, notas fiscais, comandas e PDV. **Exceção (pedido do usuário, 2026-12-23):** despesas do dia a dia, sobra de cocos e média de venda por coco (`docs/api.md` §5.2).
- Cadastro público, gestão de usuários pela interface, permissões complexas, múltiplos estabelecimentos.
- Integração real com Ton, webhooks públicos da Ton, conciliação de pagamentos ou qualquer dependência dessa API.
- LLM, agente de IA, n8n, Redis, Kafka, PostgreSQL, filas externas ou serviços pagos.
- Transcrição totalmente offline no dispositivo; o áudio pode ser gravado offline, mas será transcrito na VPS após a reconexão.
- Encerramento contábil imutável de caixa, exportações, push notifications e funcionalidades não solicitadas.

## 3. Stack e decisões arquiteturais

| Camada | Tecnologia | Observação |
|---|---|---|
| Frontend | Next.js + TypeScript | App Router; componentes client-side para microfone, IndexedDB e interações locais |
| UI | Tailwind CSS + Lucide | Componentes acessíveis e interface simples |
| Backend | Go + Gin | API REST e regras de negócio |
| Banco | SQLite | Arquivo local persistente; sem servidor de banco dedicado |
| Acesso ao banco | `database/sql` + `modernc.org/sqlite` | Driver sem CGO; SQL parametrizado e migrations versionadas |
| Autenticação | JWT + refresh token | Cookies seguros, escopo same-origin |
| Captura | `getUserMedia()` + `MediaRecorder` | Negociar formato de gravação suportado no navegador |
| Transcrição | Whisper.cpp | Reutilizar instância existente na VPS; modelo multilíngue, preferencialmente Base para início |
| Áudio | FFmpeg | Normalização no backend/serviço quando necessária |
| Interpretação | Go, baseada em regras | Sem dependência de API de LLM |
| Offline | Service Worker + IndexedDB | App shell, cache mínimo e outbox persistente |
| Infra | Docker Compose + Dokploy + Cloudflare/HTTPS | Reaproveitar VPS e domínio, sem provisionamento duplicado |

As versões exatas das dependências devem ser selecionadas e fixadas durante a implementação, considerando o ambiente real. Preferir dependências estáveis, pequenas e justificadas. Não adicionar ORM ou bibliotecas de estado global sem necessidade.

### 3.1 Topologia

```mermaid
flowchart TD
    U[Celular / PWA] -->|HTTPS, mesma origem| F[Next.js / TypeScript]
    U --- I[(IndexedDB: outbox e cache local)]
    F -->|/api/* por proxy interno| B[Go / Gin]
    B --> D[(SQLite em volume persistente)]
    B -->|HTTP privado| W[Whisper.cpp existente na VPS]
    B --> P[Interpretador monetário em Go]
    T[Ton - integração futura, não implementada] -.-> B
```

- Deploy inicial: dois novos containers (`frontend` e `backend`), se o Whisper.cpp existente já estiver funcional; o Whisper é um terceiro componente lógico, não uma nova instância obrigatória.
- O backend acessa o Whisper por endereço privado configurado em variável de ambiente. Não expor Whisper, arquivo SQLite ou endpoints internos publicamente.
- Usar uma única origem HTTPS pública para frontend e API (proxy/rewrite de `/api/*`, configurado e testado no ambiente real). Evitar CORS e cookies cross-site desnecessários.
- FFmpeg pode estar no container do backend se a conversão for necessária; evitar novo serviço isolado apenas para isso.
- Manter o backend em uma única réplica inicialmente, com acesso ao SQLite em disco local persistente.
- Não alterar, reinstalar ou interromper o Whisper existente nem outros serviços da VPS sem aprovação explícita.

### 3.2 Estrutura sugerida do repositório

```text
cococash/
├── spec.md
├── tasks.md                  # gerado no planejamento de implementação
├── README.md
├── .env.example
├── .gitignore
├── docker-compose.yml
├── frontend/
│   ├── src/
│   │   ├── app/
│   │   │   ├── login/
│   │   │   └── (app)/
│   │   │       ├── page.tsx
│   │   │       ├── historico/
│   │   │       └── relatorios/
│   │   ├── components/
│   │   ├── features/
│   │   │   ├── auth/
│   │   │   ├── recorder/
│   │   │   ├── sales/
│   │   │   ├── reports/
│   │   │   └── offline/
│   │   ├── lib/
│   │   └── types/
│   ├── public/
│   │   ├── icons/
│   │   └── sw.js             # ou gerado por solução PWA escolhida
│   ├── package.json
│   └── Dockerfile
├── backend/
│   ├── cmd/
│   │   ├── api/
│   │   └── admin/            # criação segura do usuário inicial
│   ├── internal/
│   │   ├── auth/
│   │   ├── sales/
│   │   ├── reports/
│   │   ├── voice/
│   │   ├── transcription/
│   │   ├── database/
│   │   ├── config/
│   │   └── http/
│   ├── migrations/
│   ├── go.mod
│   └── Dockerfile
└── docs/
    ├── api.md
    ├── deployment.md
    └── test-plan.md
```

Estrutura orientativa. Se o repositório já possuir convenções válidas, preservá-las. Evitar arquiteturas excessivamente abstratas; separar HTTP, regras de negócio e persistência apenas onde útil para testes e manutenção.

## 4. Experiência do usuário

### 4.1 Login

- Campos de e-mail/usuário e senha, botão Entrar, feedback de erro legível.
- Sem cadastro público ou recuperação de senha por e-mail no MVP.
- Sessão persistente renovada automaticamente quando possível.
- Primeiro login exige internet. Um acesso offline posterior só pode continuar no dispositivo previamente autenticado, para o mesmo usuário.
- Sair explicitamente encerra a sessão e bloqueia o acesso offline. Se existirem áudios pendentes, alertar e oferecer sincronização antes de sair; não descartá-los silenciosamente nem associá-los a outra conta.

### 4.2 Página inicial `/`

Elementos em ordem de prioridade:

1. Faturamento de hoje, em fonte grande e moeda brasileira.
2. Microfone grande, com rótulo **Registrar venda** e instrução “Toque e fale o valor”.
3. Quantidade de vendas do dia e feedback de pendências (se houver).
4. Resumo da semana e do mês, em cartões compactos.
5. Últimas vendas, com valor, hora e ação para editar.
6. Navegação inferior: Início, Histórico, Relatórios.

Wireframe ilustrativo:

```text
┌──────────────────────────────┐
│ CocoCash             Ajustes │
│                              │
│ Vendas de hoje               │
│ R$ 235,00                    │
│ 18 vendas                    │
│                              │
│            [ MIC ]           │
│       Registrar venda        │
│       Toque e fale o valor   │
│                              │
│ Semana          Mês          │
│ R$ 1.250,00     R$ 4.350,00  │
│                              │
│ Últimas vendas               │
│ R$ 15,00  16:10       Editar │
│ R$  5,00  15:45       Editar │
│ R$ 30,00  15:30       Editar │
│                              │
│ Início   Histórico  Relatórios│
└──────────────────────────────┘
```

Ações de ajuste limitadas a sessão/logout e informações essenciais; não criar tela de configuração extensa. Identidade inicial: verde/coco, alto contraste, fundo claro ou escuro conforme escolha de design, sem excesso de elementos. Nome e paleta são provisórios, não dependências do domínio.

### 4.3 Estados do registro por voz

| Estado | Feedback e ação |
|---|---|
| Pronto | Microfone, “Toque e fale o valor” |
| Gravando | Indicador visível, duração, botão Parar e opção Cancelar |
| Enviando/processando | “Processando venda…”, sem bloquear permanentemente outras gravações |
| Registrado | “Venda registrada: R$ 15,00”, valor em destaque e ação Editar/Desfazer |
| Offline/aguardando | “Áudio salvo. Aguardando conexão”, contador de pendências |
| Precisa revisar | Exibir transcrição e pedir valor correto ou descarte |
| Falha recuperável | Mensagem clara, tentativa automática limitada e ação Tentar novamente |
| Permissão negada | Orientar como permitir o microfone; sem registrar venda fictícia |

- Toque para iniciar, novo toque para parar; não exigir que o vendedor mantenha o dedo pressionado.
- Não manter microfone capturando após encerrar, cancelar ou sair da tela; tratar interrupções do dispositivo.
- Mostrar recibo visual a cada sucesso. Não fazer confirmação obrigatória para valores inequívocos.
- Sem modal bloqueante para cada venda válida. Revisões pendentes podem ser resolvidas depois.
- Se o vendedor tocar duas vezes rapidamente, não criar duas gravações involuntárias.

### 4.4 Histórico `/historico`

- Ordenar vendas da mais recente para a mais antiga, pela data efetiva da venda.
- Filtros por período/data, com paginação ou carregamento incremental.
- Exibir valor, data/hora e, quando pertinente, status e origem; não exigir conhecimento técnico do vendedor.
- Mostrar pendências de voz/revisão em seção distinta; não somá-las às vendas confirmadas.
- Editar valor em modal simples, exibindo transcrição original quando disponível.
- Cancelar/desfazer venda com ação explícita e proteção contra toques acidentais. Cancelamento lógico, não exclusão física de registro confirmado.
- Ao editar/cancelar, atualizar dashboard, histórico e relatórios.

### 4.5 Relatórios `/relatorios`

- Seletores Dia, Semana e Mês, com navegação para períodos anteriores e retorno ao atual.
- Mostrar faturamento bruto informado, número de vendas, ticket médio e gráfico simples de distribuição temporal.
- Dia: distribuição por hora; semana: por dia; mês: por dia (ou agrupamento semanal explicitamente rotulado, se necessário à legibilidade).
- Estados vazios devem mostrar R$ 0,00 e nenhuma venda, sem divisão por zero.
- Indicar última atualização quando dados forem de cache; exibir que pendências não foram incluídas.
- Não chamar faturamento de lucro nem de pagamento conciliado.

### 4.6 Acessibilidade e responsividade

- Priorizar telas de 360–430 px, mas funcionar em desktop.
- Alvos de toque confortáveis (meta de pelo menos 44–48 CSS px), fonte legível, contraste adequado e navegação sem depender apenas de cores.
- Microfone e ícones devem ter nomes acessíveis; usar regiões de anúncio de status sem excesso de mensagens.
- Evitar animações e gráficos pesados que prejudiquem celulares modestos.
- Testar no dispositivo real do vendedor; incluir Android/Chrome e, quando disponível, iOS/Safari instalado e navegador.

## 5. Registro por voz e processamento de áudio

### 5.1 Fluxo normal

1. Vendedor inicia uma gravação; gerar UUID único da operação e registrar timestamp de captura.
2. Capturar áudio com APIs nativas do navegador, negociando MIME suportado (`MediaRecorder.isTypeSupported` quando disponível).
3. Ao parar, persistir Blob, UUID, usuário e timestamp no IndexedDB **antes de enviar**. Se a persistência falhar, mostrar erro e não prometer que o áudio foi salvo.
4. Quando online, enviar áudio por `multipart/form-data` para a API autenticada.
5. Backend valida formato, tamanho, duração, usuário, timestamp e idempotência. Normalizar áudio via FFmpeg se necessário para o endpoint real do Whisper.
6. Backend chama Whisper.cpp configurado para português (`pt`), com tradução desabilitada, por rede privada.
7. Interpretador recebe a transcrição e produz um resultado: `accepted` (valor válido) ou `needs_review` (ausente/ambíguo). Falhas de infraestrutura não são vendas.
8. Em transação curta no SQLite, persistir o resultado da operação e, se aceito, a venda associada. Não manter transação de escrita aberta durante a transcrição.
9. Retornar o resultado persistido; cliente remove o Blob da outbox somente após confirmação de que a venda ou a revisão foi gravada no servidor.
10. Atualizar dados visíveis. Se houver revisão, o vendedor pode confirmar/corrigir o valor da gravação ou descartá-la.

### 5.2 Integração Whisper.cpp

- Criar interface de transcrição em Go e um adapter HTTP para a instância existente. Permitir mock nos testes.
- Descobrir e validar o endpoint, formato de resposta, limites, modelo e rede privada reais antes de implementar o adapter definitivo. Não presumir URL ou credenciais.
- Usar modelo multilíngue, não `.en`. Preferência inicial: Base, desde que instalado e adequado aos testes; avaliar Tiny/Small somente se necessário.
- Definir limites configuráveis de gravação (proposta: 15 segundos, 10 MiB) e timeouts compatíveis com o proxy e o servidor. São parâmetros iniciais a validar na VPS.
- Tratar arquivo vazio, áudio corrompido, ausência de fala, timeout, serviço indisponível e formato não suportado.
- Não inventar transcrição ou valor quando Whisper falhar. Não chamar APIs externas pagas como fallback.
- Usar arquivos temporários seguros, se necessários, com limpeza em sucesso e falha. Não armazenar áudio permanentemente no servidor; persistir somente transcrição e resultado necessários ao negócio.
- Evitar vazamento de conteúdo em logs. Registrar métricas de duração, erros e identificadores de operação sem logar áudio, tokens ou transcrições completas.
- Limitar concorrência de transcrição de acordo com a capacidade real da VPS, sem bloquear o restante da API. Em sobrecarga, responder com erro recuperável e preservar outbox. Um timeout pode deixar uma operação em andamento; o reenvio deverá ser seguro.

### 5.3 Experiência de linguagem natural

O vendedor será orientado a falar principalmente o valor, mas **não deverá decorar uma frase ou palavra-chave obrigatória**. A presença de “vendi”, “reais”, “água de coco” ou “litro” não é condição para registrar quando houver um único valor inequívoco.

A quantidade, o produto e a forma de pagamento não são obrigatórios. No MVP, não inferir preço de tabela nem cadastrar produtos. “Um litro” sozinho não informa quanto foi vendido.

## 6. Interpretador monetário em Go

### 6.1 Contrato interno sugerido

```go
type ParseResult struct {
    Status      string // accepted | needs_review
    AmountCents *int64 // nil quando não há valor seguro
    Reason      string // código de motivo, quando aplicável
}
```

- Normalizar caixa, espaços, acentos quando necessário, símbolos monetários e variantes de números em português.
- Reconhecer valores em algarismos (`15`, `R$ 15,50`, `15 reais`) e por extenso (`quinze`, `vinte e cinco reais`, `cinquenta centavos`).
- Reconhecer centavos explícitos e construções coloquiais inequívocas (`sete e cinquenta`).
- Diferenciar unidade física (litro, garrafa, copo, unidade) de valor monetário.
- Aceitar um valor isolado em contexto de gravação de venda; quando coexistirem vários números, usar contexto explícito para resolver ou enviar à revisão.
- Distinguir total de preço unitário. Não somar números encontrados cegamente. Multiplicação só quando quantidade e preço por unidade estiverem claramente declarados.
- Não inferir valores negativos, troco, pagamentos incompletos, alternativas, comandos de cancelamento ou descontos sem regra explícita; enviar à revisão se a venda final for incerta.
- Não interpretar a transcrição como instrução executável, SQL ou código; é entrada não confiável.
- Usar centavos inteiros (`int64`) de ponta a ponta; converter texto decimal sem `float32/float64` para persistência. Definir limites razoáveis de valor, configuráveis/documentados (proposta: R$ 0,01 a R$ 10.000,00 por venda), e tratar overflow.
- Regras determinísticas, testáveis e independentes de uma frase fixa. Não usar uma única regex como solução completa; também não adicionar LLM no MVP.
- “Accepted” significa interpretação inequívoca segundo as regras, não garantia de que a transcrição acústica esteja correta. Manter valor visível, correção fácil e validar precisão empiricamente.

### 6.2 Casos mínimos de teste

| Entrada de transcrição | Resultado |
|---|---|
| `15` | 1500 centavos |
| `R$ 15,00` | 1500 |
| `quinze` | 1500 |
| `quinze reais` | 1500 |
| `vendi quinze reais` | 1500 |
| `vendi um litro de 15 reais` | 1500 |
| `vendi um litro por quinze reais` | 1500 |
| `mais cinco reais` | 500 |
| `uma água de coco por dez reais` | 1000 |
| `sete e cinquenta` | 750 |
| `R$ 7,50` | 750 |
| `sete reais e cinco centavos` | 705 |
| `sete reais e cinquenta centavos` | 750 |
| `cinquenta centavos` | 50 |
| `cento e cinquenta reais` | 15000 |
| `dois litros por trinta reais no total` | 3000 |
| `dois litros, quinze reais cada` | 3000 |
| `vendi dois litros de quinze reais` | Revisão: total ou unitário não explícito |
| `vendi um litro` | Revisão: valor ausente |
| `dez ou quinze reais` | Revisão: valores alternativos |
| `recebi vinte e dei cinco de troco` | Revisão: fluxo de pagamento não suportado no MVP |
| `não vendi quinze reais` | Revisão: negação |
| `zero reais` | Revisão: valor inválido |
| `menos cinco reais` | Revisão: valor inválido |
| silêncio / texto sem valor | Revisão: nenhum valor confiável |

Os casos são mínimos, não uma lista fechada de frases. Adicionar testes de variantes, formatos numéricos, ruído da transcrição, múltiplos valores e limites. Usar teste unitário tabelado em Go; a regra de não inventar valores prevalece sobre a tentativa de aceitar toda frase.

## 7. Persistência e modelo de dados

SQLite é a fonte de verdade para vendas confirmadas. O banco deve continuar pequeno e simples, mas com constraints, índices e integridade. Usar migrations SQL versionadas. Os esquemas abaixo são contratos lógicos; nomes/DDL podem ser refinados no planejamento sem remover as garantias.

### 7.1 `users`

| Campo | Tipo lógico | Regra |
|---|---|---|
| id | TEXT UUID | PK |
| email | TEXT | único, normalizado |
| name | TEXT | nome de exibição |
| password_hash | TEXT | Argon2id; sem senha em texto puro |
| created_at | TEXT UTC | timestamp |

### 7.2 `refresh_sessions`

| Campo | Tipo lógico | Regra |
|---|---|---|
| id | TEXT UUID | PK |
| user_id | TEXT | FK users |
| token_hash | TEXT | único; não persistir refresh token em claro |
| expires_at | TEXT UTC | expiração |
| revoked_at | TEXT UTC | nullable |
| created_at | TEXT UTC | timestamp |

Sessões podem ser implementadas com mecanismo equivalente desde que permitam renovação persistente, rotação e revogação.

### 7.3 `sales`

| Campo | Tipo lógico | Regra |
|---|---|---|
| id | TEXT UUID | PK |
| user_id | TEXT | FK users, obrigatório |
| amount_cents | INTEGER | > 0, dentro do limite do domínio |
| source | TEXT | `voice` no MVP; extensível |
| external_id | TEXT | nullable, reservado a integrações |
| payment_method | TEXT | nullable, reservado a integrações; não presumir método |
| transcription | TEXT | nullable para origens futuras, imutável para voz |
| status | TEXT | `completed` ou `canceled` |
| sold_at | TEXT UTC | instante efetivo da venda |
| created_at | TEXT UTC | criado no servidor |
| updated_at | TEXT UTC | última alteração |
| canceled_at | TEXT UTC | nullable |

Índices: `(user_id, sold_at)` e, se necessário, `(user_id, status, sold_at)`. Identificador externo deve ser único no escopo de usuário/origem quando preenchido (`UNIQUE(user_id, source, external_id)`), preparando ingestão idempotente futura. Não armazenar quantidades/produtos no MVP.

### 7.4 `voice_operations`

Tabela pequena para idempotência e revisão de gravações, sem transformar pendências em vendas fictícias.

| Campo | Tipo lógico | Regra |
|---|---|---|
| id | TEXT UUID | UUID do cliente, PK |
| user_id | TEXT | FK users |
| sold_at | TEXT UTC | timestamp original da captura |
| status | TEXT | `accepted`, `needs_review`, `discarded` |
| sale_id | TEXT | nullable, FK sales, único quando preenchido |
| transcription | TEXT | nullable |
| reason | TEXT | nullable; código de motivo de revisão |
| created_at | TEXT UTC | timestamp do servidor |
| updated_at | TEXT UTC | timestamp do servidor |

- Ao receber novamente um UUID já resolvido para o mesmo usuário, retornar a operação existente e sua venda atual, sem criar outra.
- Se o UUID pertencer a outro usuário, não revelar os dados.
- Se dois envios concorrentes processarem o mesmo áudio, constraints e transação atômica devem impedir duas vendas. Pode haver trabalho de transcrição redundante no caso de corrida; evitar quando simples, mas não sacrificar a integridade.
- Uma revisão pode ser resolvida uma única vez em transação, criando uma venda vinculada. Novas tentativas retornam o resultado já persistido.
- Descarte é idempotente. Não tratar uma gravação descartada como nova venda ao receber novamente o UUID.
- Erros temporários do Whisper ou da rede não precisam gerar registro terminal no servidor; o cliente conserva o áudio e tenta novamente.
- A criação automática ou resolução de revisão não deve reverter cancelamentos nem sobrescrever edições em reenvios tardios.

### 7.5 SQLite e backups

- Arquivo em `/data/cococash.db` (configurável), em volume persistente montado no backend.
- Habilitar `foreign_keys` em cada conexão, WAL e `busy_timeout`; verificar que as configurações foram aplicadas. Configurar pool conservador, considerando SQLite e concorrência real.
- Transações curtas; `CHECK`/`UNIQUE` para invariantes; queries parametrizadas.
- Armazenar timestamps UTC em formato consistente e comparável (ex.: RFC3339 UTC com precisão fixa); converter para o fuso do negócio na camada de relatórios.
- Backup diário consistente usando mecanismo de backup SQLite ou equivalente seguro com WAL ativo. Não apenas copiar o arquivo `.db` enquanto o processo escreve.
- Definir retenção inicial documentada (proposta: 7 dias), manter backups fora do volume principal quando possível e proteger permissões.
- Documentar e testar restauração em ambiente isolado. Não prometer recuperação de desastre se o único backup estiver na mesma VPS.
- Validar persistência após reinício e novo deploy. Não apagar volumes em migrations/deploy automatizado.

## 8. API REST

Prefixo `/api/v1`, JSON em pt-BR para mensagens de interface (códigos de erro estáveis), `multipart/form-data` para áudio. Usar contrato consistente e documentar `docs/api.md` ou OpenAPI. Rotas propostas:

| Método | Rota | Responsabilidade |
|---|---|---|
| GET | `/healthz` | Saúde básica do processo; sem detalhes sensíveis |
| POST | `/api/v1/auth/login` | Autenticar e setar cookies |
| POST | `/api/v1/auth/refresh` | Renovar/rotacionar sessão |
| POST | `/api/v1/auth/logout` | Revogar sessão e limpar cookies |
| GET | `/api/v1/auth/me` | Identidade autenticada |
| POST | `/api/v1/voice` | Enviar áudio e registrar/resolver resultado |
| GET | `/api/v1/voice/reviews` | Consultar revisões pendentes |
| GET | `/api/v1/voice/:id` | Consultar resultado de operação conhecida |
| POST | `/api/v1/voice/:id/resolve` | Confirmar/corrigir valor de gravação em revisão |
| POST | `/api/v1/voice/:id/discard` | Descartar gravação em revisão |
| GET | `/api/v1/sales` | Listar vendas com filtros/paginação |
| GET | `/api/v1/sales/:id` | Consultar venda |
| PATCH | `/api/v1/sales/:id` | Corrigir valor de venda válida |
| POST | `/api/v1/sales/:id/cancel` | Cancelar logicamente |
| GET | `/api/v1/reports/summary` | Totais atuais do dia/semana/mês e últimas vendas ou referências |
| GET | `/api/v1/reports` | Métricas e série de um período |

**Não haverá `POST /sales` público para cadastro manual avulso no MVP.** A criação passa por `SalesService` chamado a partir de voz/revisão e futuramente por adapters de pagamento.

### 8.1 Envio de voz

Multipart: `operation_id` (UUID), `sold_at` (RFC3339 com offset), `audio` (Blob), com sessão autenticada. O backend não confia em `user_id` vindo do cliente; extrai identidade da autenticação.

Exemplo de sucesso (201 para criação, 200 para reenvio idempotente):

```json
{
  "operation_id": "35df5ba0-3aaa-4bfb-b03b-d5849e918d3d",
  "status": "accepted",
  "transcription": "vendi quinze reais",
  "sale": {
    "id": "c775b5d0-b885-49e4-96da-a7757a0a5a80",
    "amount_cents": 1500,
    "source": "voice",
    "status": "completed",
    "sold_at": "2026-12-14T19:10:00Z"
  }
}
```

Exemplo de revisão duravelmente persistida (200 ou 201, escolha consistente):

```json
{
  "operation_id": "35df5ba0-3aaa-4bfb-b03b-d5849e918d3d",
  "status": "needs_review",
  "transcription": "vendi um litro",
  "reason": "amount_missing",
  "sale": null
}
```

Uma operação descartada retorna `status: discarded`, sem criar venda. O frontend só considera a outbox resolvida quando recebe um estado terminal persistido e com UUID correspondente.

### 8.2 Edição e resolução

Corpo para `PATCH /sales/:id` e `POST /voice/:id/resolve`:

```json
{ "amount_cents": 1500 }
```

Validar inteiro positivo no domínio; manter timestamp original e transcrição. Rejeitar alteração em venda cancelada, com erro claro. Resolver revisão só cria venda vinculada àquela gravação; não funciona como cadastro avulso.

### 8.3 Relatórios

`GET /api/v1/reports?period=day|week|month&date=YYYY-MM-DD` — a data é âncora local do período selecionado. Retornar início/fim local/UTC ou metadados suficientes, total em centavos, número de vendas, ticket médio em centavos e série temporal. `GET /reports/summary` retorna totais dos três períodos correntes calculados com o mesmo instante de referência.

### 8.4 Erros, autenticação e retry

Exemplo de envelope:

```json
{
  "error": {
    "code": "transcription_unavailable",
    "message": "Não foi possível processar o áudio agora.",
    "retryable": true
  }
}
```

- 400/422: entrada inválida; 401: sessão inválida; 403/404: acesso indevido sem exposição de dados; 409: conflito de estado; 413: upload grande; 415: mídia não suportada; 429/503/504: sobrecarga ou falha temporária conforme situação.
- Não retornar stack trace, caminhos, secrets ou detalhes internos ao navegador.
- O cliente distingue falha definitiva, revisão e falha recuperável. Não repetir indefinidamente um erro de validação; permitir descarte explícito ou nova gravação.
- Em timeout de rede com resultado desconhecido, consultar a operação ou reenviar o mesmo UUID, nunca criar outro identificador para a mesma gravação.

## 9. Regras de negócio e cálculo de relatórios

1. Uma gravação pode originar no máximo uma venda confirmada.
2. Apenas vendas `completed` entram no faturamento e contagem; canceladas, revisões e áudios ainda não processados não entram.
3. `total_cents = SUM(amount_cents)`; `sales_count = COUNT(*)`; ticket médio = total dividido pela quantidade, arredondado para centavo apenas na apresentação/contrato, com regra documentada. Zero vendas resulta em zero.
4. O valor representa o total da venda informado, e não preço unitário, lucro ou pagamento conciliado.
5. Dia: meia-noite local até a próxima meia-noite; semana: segunda-feira até próxima segunda; mês: primeiro dia até primeiro dia do próximo mês. Usar intervalos semiabertos `[start, end)` calculados em `America/Sao_Paulo` e convertidos para UTC.
6. Fechamentos são agregações automáticas, não tabelas de totais redundantes nem encerramento manual. Correções/cancelamentos e sincronização tardia recalculam o período original, inclusive se for anterior ao dia atual.
7. Validar timestamp do cliente, incluindo formatos inválidos e datas futuras implausíveis (tolerância configurável). Não substituir silenciosamente uma data inválida pela data de recebimento; comunicar o erro. Não confiar no relógio do aparelho como prova independente da venda.
8. Toda consulta, alteração e cálculo é restrito ao usuário autenticado.
9. Reenvios não criam duplicatas e não desfazem alterações posteriores.
10. Sempre distinguir total confirmado de registros pendentes; não estimar valor de áudio não transcrito.

Exemplo: vendas de R$ 15,00, R$ 5,00 e R$ 30,00 totalizam R$ 50,00. Corrigir a primeira para R$ 10,00 resulta em R$ 45,00. Cancelar a segunda resulta em R$ 40,00 e duas vendas confirmadas.

## 10. Estratégia PWA e offline

### 10.1 Instalação e cache

- Manifesto com nome, nome curto, ícones 192/512 e maskable, `start_url`, `scope`, `display: standalone`, cores e idioma.
- Service Worker versionado; cache do app shell e assets estáticos necessários à abertura offline após acesso online bem-sucedido.
- Estratégia de cache que funcione com a arquitetura Next.js escolhida. Validar navegação e reload offline reais, não apenas a tela já aberta.
- Não cachear indiscriminadamente respostas HTTP autenticadas via Service Worker. Dados recentes de dashboard/histórico podem ser armazenados explicitamente no IndexedDB, segregados por conta, com timestamp de atualização e política de limpeza.
- Ao instalar atualização do PWA, preservar IndexedDB e outbox; não perder gravações ao atualizar caches.
- Instruções simples de instalação conforme navegador; sem dependência exclusiva de evento de instalação específico.

### 10.2 Outbox IndexedDB

Registro local proposto:

```ts
type VoiceOutboxItem = {
  operationId: string;
  ownerId: string;
  soldAt: string;
  audio: Blob;
  mimeType: string;
  state: 'queued' | 'uploading' | 'retry_wait' | 'blocked';
  attempts: number;
  nextAttemptAt?: number;
  lastErrorCode?: string;
  createdAt: string;
};
```

- A mesma outbox é usada online e offline; gravar localmente primeiro protege contra desconexão durante upload.
- Recarregar pendências ao abrir/reabrir o app; recuperar itens em `uploading` após interrupção e manter UUID.
- Enviar preferencialmente de forma serial no MVP para não sobrecarregar Whisper/SQLite. Proteger contra duas abas quando viável; idempotência no servidor é obrigatória mesmo assim.
- Disparar sincronização ao inicializar, recuperar conectividade, voltar à tela e em intervalos/backoff moderados enquanto o app estiver ativo. `navigator.onLine` é apenas uma indicação; a API confirma a conectividade efetiva.
- Backoff exponencial limitado, respeitando `Retry-After` quando disponível, e opção de tentar novamente. Não criar loop agressivo em modo offline.
- Renovar sessão uma vez quando necessário; se falhar, manter fila e solicitar login da mesma conta. Nunca enviar pendências de outra conta.
- Após resposta terminal persistida (`accepted`, `needs_review` ou `discarded`), remover Blob da fila e reconciliar a UI. Revisões já estarão persistidas no servidor e poderão ser resolvidas online.
- Se a rede cair depois de a API gravar e antes de a resposta chegar, preservar áudio e UUID; reenvio devolve a operação existente.
- Mostrar quantidade pendente e aviso de que valores ainda não foram somados. Permitir visualizar situação, tentar novamente e descartar explicitamente uma gravação não processada; se resultado de envio anterior for desconhecido, consultar o servidor antes de concluir descarte/cancelamento e informar a limitação offline.
- Edição, cancelamento e resolução de revisão são online no MVP; offline, explicar claramente a indisponibilidade. Não criar uma segunda fila de mutações financeiras sem requisito.
- Dados em cache são identificados como desatualizados e não incluem valores desconhecidos das gravações locais.
- Considerar `navigator.storage.persist()` quando disponível; lidar com recusa, quota e erros. Armazenamento local pode ser removido pelo navegador/sistema/usuário; não prometer retenção ilimitada. Exibir erro quando não for possível salvar uma gravação.

### 10.3 Limite explícito da sincronização

O PWA **não promete** transcrição no celular, envio com o aplicativo totalmente fechado ou execução contínua em segundo plano. Background Sync pode ser aprimoramento futuro; não é requisito nem dependência. A garantia funcional é retomar o envio com a conexão restabelecida, o PWA aberto e a sessão válida.

## 11. Autenticação, segurança e privacidade

- Criar usuário inicial por comando de administração/seed controlado, sem senha default commitada e sem cadastro público.
- Hash de senha Argon2id com salt aleatório, parâmetros documentados e comparação segura.
- Access token JWT assinado com algoritmo explicitamente permitido; validar assinatura, expiração, emissor/audiência quando definidos e `sub`. Segredo forte mantido no servidor.
- Refresh token opaco aleatório, armazenado como hash, rotação e revogação; proposta inicial: access de 15 minutos e refresh de 30 dias, configuráveis.
- Cookies HttpOnly, Secure, SameSite apropriado e escopo restrito; não persistir JWT/refresh token em `localStorage` ou IndexedDB. Sessão persistente por cookies; metadados locais de acesso offline não são credenciais.
- Como a API usa cookies, proteger mutações contra CSRF com verificação de Origin e/ou token CSRF compatível com o desenho escolhido; não depender apenas do JWT. Evitar CORS permissivo.
- Limitar tentativas de login, tamanho de uploads e concorrência de transcrição; não desabilitar segurança para facilitar deploy.
- Validar todas as entradas no backend. UI não substitui autorização ou validação.
- Usar TLS público e rede privada para comunicação com Whisper. Sanitizar mensagens de erro e logs; não registrar senhas, tokens, áudio ou secrets.
- Não disponibilizar endpoints de leitura do SQLite ou arquivos de áudio publicamente.
- A experiência offline pressupõe confiança no dispositivo previamente autenticado; não equivale à validação de uma sessão revogada no servidor. Sair do app bloqueia acesso local e protege dados pendentes. Não prometer isolamento contra quem possui acesso físico ao perfil do navegador.
- Transcrições são dados do vendedor; reter somente o necessário para correção. Não enviar áudio para terceiros além do serviço Whisper self-hosted. Documentar retenção e backup.

## 12. Preparação para Ton (sem implementar)

Manter o núcleo de vendas independente da origem. Exemplo conceitual:

```go
type RegisterSaleInput struct {
    UserID        string
    AmountCents   int64
    Source        string
    ExternalID    *string
    PaymentMethod *string
    SoldAt        time.Time
    Transcription *string
}
```

`SalesService` centraliza validação, persistência e regras financeiras. No MVP, apenas o fluxo autenticado de voz/revisão chama o serviço. Não expor um endpoint genérico de criação sem autenticação.

Futuramente, se a Ton oferecer API/webhook autorizado para a conta do vendedor, um adapter poderá:

- validar autenticidade/assinatura dos eventos conforme documentação oficial;
- mapear IDs externos e estados da transação, considerar estornos e duplicações de eventos;
- registrar ou conciliar venda usando o mesmo domínio;
- impedir dupla contagem entre voz e maquininha por estratégia de conciliação explícita, não apenas pelo ID de webhook;
- definir quando uma venda por voz deve ser usada para dinheiro/Pix/cartão, sem presumir hoje a disponibilidade ou formato da API.

Nada disso será implementado no MVP. Não adicionar webhook fictício nem credenciais Ton. O faturamento atual é exclusivamente informado por voz e corrigido pelo vendedor.

## 13. Infraestrutura, configuração e operação

### 13.1 Variáveis de ambiente

Exemplo de chaves (nomes ajustáveis no código, sem valores secretos):

```dotenv
APP_ENV=production
APP_ORIGIN=https://<subdominio>
APP_PORT=8080
APP_TIMEZONE=America/Sao_Paulo
SQLITE_PATH=/data/cococash.db
JWT_SECRET=
JWT_ACCESS_TTL=15m
REFRESH_TTL=720h
WHISPER_BASE_URL=
WHISPER_INFERENCE_PATH=
WHISPER_LANGUAGE=pt
WHISPER_TIMEOUT=60s
MAX_AUDIO_BYTES=10485760
MAX_AUDIO_DURATION_SECONDS=15
MAX_SALE_CENTS=1000000
```

- Valores acima são propostas, exceto restrições de domínio já definidas; validar timeout/limites com proxy, serviço existente e aparelho.
- Não expor segredos em variáveis `NEXT_PUBLIC_*`. Manter `.env.example` sem credenciais.
- Falhar de modo claro quando configuração essencial não existir. Permitir mock de transcrição apenas em desenvolvimento/testes, nunca fallback silencioso em produção.

### 13.2 Docker e Dokploy

- Dockerfiles para frontend e backend, builds reproduzíveis e imagens de runtime enxutas; executar como usuário não root quando compatível.
- Compose com frontend, backend, rede privada e volume SQLite. Conectar ao Whisper existente conforme rede/endereço efetivamente disponível.
- HTTPS via infraestrutura existente; conferir proxy de `/api`, upload, timeout, cookies e gravação no navegador.
- Migrations executadas de forma controlada e documentada; não recriar banco em cada deploy.
- Healthcheck do app/backend e verificação operacional do Whisper separada, sem tirar toda a API do ar se só a transcrição falhar.
- Limites de CPU/memória ajustados após medição. Não exigir GPU, Redis, banco remoto ou novos serviços pagos.
- Configurar rotina de backup, restauração, logs e rollback de deploy. Não executar deploy real, mudar DNS, acessar secrets de produção ou alterar infraestrutura existente sem autorização.

### 13.3 Prova de conceito Whisper — gate de viabilidade

Antes de considerar a solução pronta, validar em ambiente real ou equivalente:

- Obter pelo menos 20 áudios representativos (com autorização do vendedor), incluindo valores simples, centavos, quantidade + valor e ruído de ambiente. Não commitar arquivos pessoais sem autorização.
- Medir latência ponta a ponta, precisão do valor final, casos de revisão, uso de CPU/RAM e falhas.
- Metas iniciais para avaliação: pelo menos 90% de valores corretos automaticamente em comandos simples/claros e nenhuma interpretação monetária inventada nos casos de teste deliberadamente ambíguos; meta aspiracional de mediana de até 5 s após encerrar uma gravação curta, em conexão normal. Reportar falsos positivos separadamente. Amostra pequena não garante desempenho futuro.
- Se Base não atender, investigar configuração, normalização, ruído e modelo alternativo dentro da capacidade existente. Não alterar o modelo compartilhado sem aprovação.
- Se não houver acesso ao serviço/áudios reais, usar mock e fixtures para desenvolver, registrar bloqueio e manter teste de integração real como pendente. Não declarar precisão/latência validadas sem medições.

## 14. Testes e critérios de aceite

### 14.1 Testes automatizados

- Go: testes tabelados do interpretador (seção 6), validações de valores, autenticação, serviço de vendas e cálculos de intervalo em fuso local.
- Integração backend com SQLite temporário: migrations, registro, edição, cancelamento, isolamento de usuário, reenvio concorrente, resolução idempotente, falhas e relatórios.
- Adapter Whisper: mock HTTP de sucesso, timeout, resposta inválida e indisponibilidade; teste real separado e configurável.
- Frontend: testes de formatação BRL, estados de gravação, outbox, recuperação de sessão e sincronização; testes com IndexedDB simulado quando adequado.
- E2E: fluxo login → gravação simulada → venda → editar → cancelar → relatório; fluxo offline → reload → reconectar → envio; casos de resposta perdida e token expirado.
- Teste de produção do PWA com build real (não apenas dev server), manifest, service worker, mesma origem HTTPS e permissões.

### 14.2 Critérios funcionais verificáveis

| ID | Cenário | Resultado obrigatório |
|---|---|---|
| AC-01 | Login válido/inválido e sessão | Login correto, proteção das rotas, renovação e logout funcionais |
| AC-02 | Falar “quinze reais” | Uma venda de R$ 15,00 e total atualizado sem confirmação obrigatória |
| AC-03 | Falar variantes de um mesmo valor | Mesmo resultado sem exigir frase fixa |
| AC-04 | Falar “um litro” / valor ambíguo | Revisão, nenhuma venda ou valor inventado |
| AC-05 | Corrigir venda de R$ 15 para R$ 10 | Histórico e totais refletem diferença; transcrição/data preservadas |
| AC-06 | Cancelar venda | Não entra mais nos totais, registro preservado |
| AC-07 | Gravar offline e recarregar o PWA | Áudio/UUID/data continuam locais; pendência visível |
| AC-08 | Reconectar com app aberto | Envio automático, venda criada e Blob removido após resposta persistida |
| AC-09 | Resposta perdida após gravação no servidor | Reenvio do mesmo UUID não duplica venda nem reverte edição/cancelamento |
| AC-10 | JWT expirado offline | Gravação local possível em dispositivo previamente autorizado; sincronização só após autenticação válida |
| AC-11 | Whisper indisponível | Sem venda fictícia; áudio preservado e erro recuperável |
| AC-12 | Venda offline antes da meia-noite e envio depois | Venda atribuída ao dia local da captura |
| AC-13 | Relatórios de dia/semana/mês | Intervalos corretos, contagem, total e ticket médio exatos |
| AC-14 | Período sem vendas | R$ 0,00 e interface sem erros |
| AC-15 | Reiniciar containers / novo deploy | Banco permanece intacto |
| AC-16 | Negar microfone ou áudio inválido | Feedback compreensível, sem venda falsa |
| AC-17 | Resolver revisão duas vezes | Uma única venda criada |
| AC-18 | Acessar dados de outra conta | Acesso negado, sem vazamento |
| AC-19 | Instalar/abrir PWA offline após primeiro acesso | App shell e gravação disponíveis no dispositivo suportado |
| AC-20 | Backup e restore | Backup consistente restaurado em ambiente isolado |
| AC-21 | Logout com pendência ou troca de conta | Pendência não some silenciosamente nem é enviada por outra conta |
| AC-22 | Quota de armazenamento / falha ao persistir áudio | Erro explícito; app não afirma ter salvado o áudio |
| AC-23 | Dados cacheados offline | Exibir última atualização e não incluir valores ainda desconhecidos |
| AC-24 | Reenvios concorrentes do mesmo UUID | Constraints/transação garantem uma venda no máximo |
| AC-25 | Origem de venda futura | Domínio possui origem e ID externo, mas nenhuma integração Ton ativa |

### 14.3 Definição de pronto

- Código implementado dentro do escopo e sem dependências pagas.
- Testes, lint, typecheck e builds executados; resultados reais documentados.
- Migrations reproduzíveis e dados persistentes em volume.
- Fluxos de voz, correção, cancelamento, offline e relatórios demonstrados em ambiente de teste.
- Segurança mínima e isolamento de usuário verificados.
- Documentação de configuração, operação, backup/restore e execução local atualizada.
- Bloqueios externos explicitamente registrados. Deploy real e validação com vendedor/Whisper real só são considerados concluídos após execução e evidências; não confundir mocks com aceite de produção.

## 15. Ordem de implementação sugerida

O agente de planejamento deverá decompor esta especificação em tarefas pequenas, com dependências, arquivos alvo, critérios de aceite e comandos de validação. Esta ordem é uma referência, não um plano de tarefas já executado:

1. Inspecionar repositório, convenções/orquestração existente e configuração disponível do Whisper; registrar hipóteses e bloqueios.
2. Fundação: monorepo, config, SQLite, migrations, testes básicos e autenticação.
3. Domínio: interpretador, vendas, revisões, idempotência, relatórios e testes.
4. Integração Whisper: adapter, áudio, limites, erros, mock e validação real quando disponível.
5. Frontend: login, dashboard, microfone, feedback, histórico, revisão e relatórios.
6. PWA: app shell, IndexedDB/outbox, sincronização, isolamento de sessão e testes offline.
7. Infraestrutura: Docker, persistência, backup, docs e validação de build/integração.
8. Homologação: aparelho real, áudios reais, ajustes, aprovação e deploy autorizado.

Evitar que vários agentes editem o mesmo arquivo ou migration simultaneamente. Usar fronteiras de responsabilidade e integrar alterações em ordem de dependência. Não expandir escopo em nome de escalabilidade futura.

## 16. Pendências e decisões a validar

- Nome definitivo, identidade visual e subdomínio não foram definidos; usar CocoCash e configuração provisória.
- O Whisper.cpp foi informado como existente na VPS, mas endpoint, versão, modelo, rede, capacidade e formato de resposta não foram verificados nesta especificação.
- Aparelho/navegador real do vendedor e qualidade dos áudios ainda não foram testados.
- Os limites de valor, duração, upload, tokens, backup e metas de latência são defaults propostos, passíveis de ajuste fundamentado durante testes.
- O tratamento offline tem limites de armazenamento e execução do navegador; não há transcrição local nem garantia de sincronização com app fechado.
- JWT com refresh token, cookies same-origin, horário de captura e revisão para ambiguidades são decisões técnicas explícitas para o MVP.
- Acesso à API Ton permanece não confirmado e não é dependência de entrega.

**Fim da especificação.**
