# CocoCash v2: digitação em primeiro lugar, multiusuário e painel admin

Data: 2026-12-17. Status: proposta, nada implementado.

## 1. Objetivo
- "Digitar valor" vira a ação principal; a gravação por voz continua como opção secundária.
- Vários clientes, cada um com seus dados.
- Painel administrativo para criar clientes, trocar senha, cobrar e bloquear.
- Corrigir os pontos de segurança.

## 2. Regras que não podem ser quebradas (já está em produção)
1. Nenhuma venda some do histórico nem dos relatórios, inclusive as registradas por voz (`source='voice'`).
2. Migrations só adicionam. Nada de DROP, DELETE ou recriação de tabela. `voice_operations` e `transcription` continuam no banco.
3. Nunca `docker compose down -v`. Não renomear o projeto Compose nem os volumes.
4. Desenvolver e testar em branch separada, com uma CÓPIA do banco. Não fazer push na `main` antes de conferir se o Dokploy publica sozinho.
5. Antes de cada deploy: backup, cópia para fora da VPS e teste de restauração.
6. Deploy em horário sem venda. Há uma breve indisponibilidade; o lançamento manual fica na fila do aparelho.
7. Antes e depois do deploy, comparar quantidade e soma das vendas por usuário e status. Têm que bater.

## 3. Fases

### Fase 0: preparação
- [ ] Backup do banco de produção e cópia fora da VPS; testar restauração.
- [ ] No celular do cliente atual, com internet: enviar pendências e resolver gravações em revisão.
- [ ] Agendar backup diário e envio para fora (cron ou Dokploy).

### Fase 1: segurança
- [ ] Login: contar a tentativa antes de conferir a senha e limitar verificações Argon2 simultâneas.
- [ ] Limite de memória no serviço backend.
- [ ] Cabeçalhos HSTS e CSP (testar o service worker com a CSP).
- [ ] Conferir que a porta 3000 não está aberta para a internet.
- [ ] Limite de envios de áudio por usuário, para um não travar a fila dos outros.
- [ ] FFmpeg: restringir protocolos e formatos aceitos.
- [ ] Medir Whisper/Groq na VPS com vários usuários.
- [ ] Rodar `go test ./...` e `govulncheck`.

### Fase 2: tela inicial
Referência visual: `docs/design.md` e `docs/design-inicio.png`. Em caso de diferença de cor ou fonte, vale o design.md.
- [ ] Botão grande "Digitar valor" no centro do Início, em verde claro (`--color-lime-soft`, #b5dc5c) com texto e ícone na mesma cor do ícone atual do microfone (`--color-on-lime`, #0f160f, próxima do fundo do app). Nunca texto branco.
- [ ] Microfone menor, abaixo, como opção ("Falar valor").
- [ ] Transcrição, revisão de gravações e envio offline continuam como hoje.
- [ ] Atualizar testes e2e.

### Fase 3: multiusuário e cobrança (migration 0002, só aditiva)
Login por e-mail OU telefone: o identificador fica na coluna `email` que já existe (telefone só com dígitos), sem recriar a tabela. A validação do backend e o campo de login passam a aceitar os dois.

`users`: `role` ('admin' | 'client', padrão 'client'), `phone`, `city`, `monthly_fee_cents`, `due_date`,
`billing_exempt` (padrão 1, para o cliente atual não ser bloqueado), `blocked_at`, `last_seen_at`.

Nova tabela `payments`: `id`, `user_id`, `amount_cents`, `months`, `paid_at`, `covers_until`, `canceled_at`, `note`, `created_at`.

Regra de bloqueio, verificada no servidor a cada requisição:
`blocked_at` preenchido OU (não isento E hoje > `due_date`). Sem tolerância: venceu e não pagou, bloqueia no dia seguinte.
É automático, sem cron e sem integração com Pix: o admin só registra o pagamento, que avança o vencimento pela quantidade de meses paga.

Pagamento adiantado:
- Opções de 1, 3, 6 meses ou outra quantidade, já na criação do cliente ou depois.
- O valor vem preenchido (mensalidade × meses) e pode ser alterado, para dar desconto.
- Cliente em dia: os meses somam a partir do vencimento atual. Cliente vencido: contam a partir da data do pagamento.
- Antes de confirmar, a tela mostra o novo vencimento.
- Lançamento errado pode ser cancelado (fica no histórico) e o vencimento é recalculado.

- [ ] Cliente bloqueado entra e consulta histórico e relatórios, mas não registra valor (digitado ou falado), não edita nem confirma revisão. O servidor recusa, não só a tela.
- [ ] Aviso de bloqueio com a chave Pix e botão de WhatsApp.
- [ ] Bloqueio NÃO apaga a fila do aparelho; o envio acontece após o desbloqueio.
- [ ] Aviso no app 3 dias antes do vencimento.
- [ ] Teste de isolamento entre dois usuários em todas as rotas.

### Fase 4: painel admin
- Mesmo login. Se `role='admin'`, o app abre o painel. Nada de digitar /admin.
- Toda rota `/api/v1/admin/*` exige `role='admin'` no servidor (esconder a tela não basta).
- O primeiro admin é criado uma única vez por CLI (`create-user --role admin`), numa conta separada da de cliente.
- Sem auto-cadastro. O admin cria a conta, o sistema gera a primeira senha (mínimo 10 caracteres, fácil de digitar), mostra uma única vez e o admin envia ao cliente. Esqueceu: o admin gera outra, que encerra as sessões.
- Mobile first; no desktop, barra lateral.
- Telas:
  - Visão geral: clientes (total, ativos, bloqueados), mensalidade recorrente (soma das mensalidades dos ativos), a receber no mês (só quem vence no mês), recebido no mês (dinheiro que entrou), vencidos, vencendo em 7 dias.
  - Clientes: lista com nome, cidade, mensalidade, vencimento, situação, último acesso.
  - Cliente: criar, editar, registrar pagamento, bloquear/desbloquear, gerar nova senha, histórico de pagamentos.
- O admin não vê as vendas dos clientes.
- Não há exclusão de cliente; só bloqueio.
- [ ] Senha do admin longa e única.

### Fase 5: fiado
- Depois de digitar o valor: botão grande "Recebido" (um toque, como hoje) e botão menor "Fiado".
- "Fiado": tocar num nome já usado ou digitar um novo. Só o nome.
- Quarta aba na barra inferior, "Fiado": total a receber, uma linha por pessoa, compras com datas e botão "Recebi" (tudo ou parte).
- Início: abaixo do total de hoje, linha pequena "R$ X no fiado", que abre a aba. Sem card novo.
- Últimas vendas e histórico: etiqueta "Fiado · nome".
- Relatórios: o fiado conta como venda no dia em que foi feito; mostrar quanto está a receber. Receber não soma de novo.
- Migration só aditiva: tabela de devedores (por usuário), tabela de recebimentos e coluna opcional do devedor em `sales`. Vendas antigas contam como recebidas.
- Funciona offline, pela mesma fila. Fiado por voz fica para depois.
- [ ] Cliente bloqueado não lança fiado novo.
- [ ] Teste: um usuário não vê os devedores de outro.

## 4. Fora do escopo por enquanto
Site de inscrição, Pix automático, mapa do Brasil (há o campo cidade), cliente se cadastrar ou trocar a própria senha.

## 5. Decisões tomadas (2026-12-17)
1. Login por e-mail ou telefone.
2. Sem tolerância.
3. Bloqueado não registra valores novos.
4. Senhas geradas pelo admin; sem auto-cadastro.
5. A voz continua, como opção secundária.

## 6. Pronto quando
- Totais de vendas iguais antes e depois.
- Cliente atual entra e registra como antes.
- Cliente A não vê nada do cliente B; cliente não acessa o admin.
- Cliente vencido é bloqueado sozinho, ainda consulta o histórico e volta a registrar após o pagamento.
- Login funciona com e-mail e com telefone.
- Pagamento de 3 meses avança o vencimento em 3 meses e não bloqueia nesse período.
- Backup diário chegando fora da VPS e restauração testada.
