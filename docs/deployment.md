# Deploy e operação

O CocoCash usa três serviços no mesmo Compose: `frontend` (Next.js), `backend` (Go) e `whisper` (whisper.cpp CPU). A decisão D-15 substitui a premissa inicial de reutilizar a instância existente. Não exponha a porta do backend, o volume SQLite ou o endpoint do Whisper na internet. Não altere uma eventual outra instância de Whisper já em uso na VPS.

## Preparar o Dokploy

1. Configure um projeto Compose apontando para este repositório e `docker-compose.yml`. Crie um `.env` privado no diretório do projeto (ou configure as mesmas variáveis no Dokploy); não versione segredos. `backend` recebe `.env` via `env_file` e valida as variáveis ao iniciar. O frontend recebe apenas `BACKEND_INTERNAL_URL=http://backend:8080` em runtime.
2. Conecte o domínio HTTPS existente ao `frontend` na porta interna 3000. O Compose publica somente o frontend, por padrão em `127.0.0.1:3000`; ajuste `FRONTEND_BIND_ADDR` e `FRONTEND_PORT` se o proxy existente exigir outra ligação. Não publique a porta 8080. Se o proxy do Dokploy entrar pela rede Docker, anexe-o à rede do projeto ou use o roteamento nativo do Dokploy, sem abrir o backend.
3. Configure uma única origem pública em `APP_ORIGIN`, por exemplo `https://caixa.exemplo.com`. O Route Handler do Next repassa `/api/*` ao backend em `BACKEND_INTERNAL_URL` (D-01), mantendo cookies e CSRF na mesma origem. Alternativamente, o proxy existente pode rotear `/api/*` diretamente ao backend, preservando path, headers, uploads e cookies; teste essa opção antes de adotá-la.
4. Monte `cococash-data` em `/data` e `cococash-backups` em `/backups`, como no Compose. O backend roda como usuário não root e usa SQLite em `/data/cococash.db`. O volume de backup é separado do volume principal. A rede Docker privada conecta backend e whisper; somente o frontend publica porta no host.
5. Faça o build e suba com `docker compose up -d --build`. Confirme `docker compose ps`, `docker compose logs --tail=100 backend`, `docker compose logs --tail=100 whisper` e `docker compose logs --tail=100 frontend`. O healthcheck HTTP do backend é `/healthz`; a saúde do Whisper é observada separadamente. Se o Whisper cair depois da subida, a API continua no ar e deve responder erro recuperável nas rotas de voz.

### Variáveis

Use `.env.example` como lista de referência. Em produção, defina ao menos `APP_ENV=production`, `APP_ORIGIN` HTTPS, `JWT_SECRET` com pelo menos 32 bytes e `COOKIE_SECURE=true`. O Compose define `TRANSCRIBER=whisper`, `WHISPER_BASE_URL=http://whisper:8080`, `WHISPER_INFERENCE_PATH=/inference` e `WHISPER_LANGUAGE=pt` para o backend. `SQLITE_PATH=/data/cococash.db`, `APP_PORT=8080`, `APP_TIMEZONE=America/Sao_Paulo`, `WHISPER_TIMEOUT=60s`, `WHISPER_MAX_CONCURRENCY=1`, `WHISPER_QUEUE_WAIT=10s`, `MAX_AUDIO_BYTES=10485760`, `MAX_AUDIO_DURATION_SECONDS=15` e `MAX_SALE_CENTS=1000000` são valores iniciais. Ajuste após medição. `BACKUP_DIR=/backups` e `BACKUP_RETENTION_DAYS=7` controlam o backup. Nunca use `NEXT_PUBLIC_*` para segredos.

O Compose mantém uma réplica do backend. Não escale o backend nem compartilhe o arquivo SQLite entre hosts. Migrations são aplicadas pelo binário da API na inicialização; verifique logs e backups antes de atualizar, sem recriar o banco.

`BACKEND_MEMORY_LIMIT=768m` limita o backend no Compose, incluindo Argon2, FFmpeg e uploads simultâneos. Meça o pico real na VPS antes de reduzir esse valor. Configure `BILLING_PIX_KEY` e `BILLING_WHATSAPP` no `.env` privado quando a cobrança estiver habilitada.

### Usuário inicial

Depois que o backend estiver saudável, execute `docker compose exec backend /app/admin create-user --email vendedor@exemplo.com --name 'Vendedor'`. A senha é lida do terminal sem eco e confirmada; não passe senha em argumento, variável de ambiente ou histórico. Para trocar: `docker compose exec backend /app/admin set-password --email vendedor@exemplo.com`.

## Serviço Whisper do Compose

`whisper/Dockerfile` compila a [release `v1.9.6`](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) do código-fonte (commit `96ec4d9823e9d0211944172da35f9f29134af990`, verificado no build), em modo CPU, e copia apenas o servidor para a imagem de runtime não root. Isso fixa o binário usado pelo Compose sem depender de uma tag móvel de imagem pré-compilada. O modelo é o `ggml-base.bin` **multilíngue** da [revisão `fb5ed936...` no repositório do autor](https://huggingface.co/ggerganov/whisper.cpp/blob/fb5ed9369c26eaf08392504d8446da431e0fffb9/ggml-base.bin), embutido na imagem após `sha256sum -c`. SHA-256 esperado: `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`. O build falha se o download mudar; cada nova imagem usa o mesmo arquivo sem baixar modelo no startup.

O servidor escuta em `0.0.0.0:8080` apenas na rede Docker privada, com `--language pt`, `--no-gpu` e sem `--translate`. `WHISPER_THREADS` controla threads (padrão 4); `WHISPER_CPUS` limita CPUs (padrão 4.0) e `WHISPER_MEMORY_LIMIT` limita RAM (padrão 2 GiB). O healthcheck consulta o servidor por dentro do container. Para trocar versão ou modelo, edite deliberadamente o Dockerfile, a revisão e o SHA-256 do modelo, faça novo build e repita os testes de transcrição; não altere esses valores por download não verificado em runtime.

Na VPS, meça CPU, RAM, latência e concorrência antes do deploy. Ela pode já executar outro Whisper, e os limites locais não provam capacidade lá. Não suba dois modelos simultâneos sem essa medição. Teste gravação no navegador do celular e a conversão FFmpeg para WAV PCM 16 kHz mono. Compare o timeout do Whisper com os timeouts do proxy e da API. `TRANSCRIBER=mock` continua apenas para desenvolvimento/testes e a API o rejeita em produção.

### Contrato e medição local (2026-12-14)

Com `docker compose up -d --build whisper backend` em um projeto isolado, o servidor aceitou `POST /inference` multipart com `file`, `language=pt`, `response_format=json`, `temperature=0` e retornou JSON `{"text":"..."}` (D-10 confirmada para esta versão). O teste opt-in do adapter pode ser repetido com `WHISPER_INTEGRATION_URL=http://<IP-privado>:8080 WHISPER_INTEGRATION_WAV=/tmp/frase.wav go test ./internal/transcription -run TestWhisperRealIntegration -v`. Não publique porta no Compose para executar esse teste; use o IP da rede Docker apenas na máquina de teste.

Os WAVs abaixo foram gerados temporariamente com Piper `pt_BR-faber-medium` fora do repositório; nenhum áudio foi commitado. A chamada direta levou 0,53–0,59 s e o fluxo autenticado `POST /api/v1/voice` levou 0,57–0,66 s nesta máquina (16 CPUs, 15 GiB). Um TTS `espeak-ng` também foi testado, mas suas quatro frases curtas foram transcritas incorretamente; portanto estes números não medem precisão com pessoas reais.

| Frase sintetizada | Transcrição observada | Resultado de `/voice` |
|---|---|---|
| quinze reais | `15 reais.` | `accepted`, 1500 centavos |
| sete e cinquenta | `7,50.` | `accepted`, 750 centavos |
| cento e cinquenta reais | `150 reais.` | `accepted`, 15000 centavos |
| vendi um litro | `Vem de um lito.` | `needs_review`, `amount_missing` |

Durante 16 inferências locais sequenciais, `docker stats --no-stream` mostrou CPU entre 387% e 397% e memória entre 277 e 287 MiB para o container Whisper; em repouso, aproximadamente 185 MiB. Com Whisper parado, `/healthz` do backend continuou 200 e `/voice` respondeu 503 `transcription_unavailable` com `retryable: true`. Esses resultados são **apenas locais**. Antes do deploy, medir na VPS com as outras cargas existentes e áudios reais autorizados; ajustar `WHISPER_THREADS`, `WHISPER_CPUS`, `WHISPER_MEMORY_LIMIT`, concorrência e timeout conforme a capacidade observada.

## Transcrição Groq (opcional)

**Desligada por padrão.** Com `GROQ_API_KEY` vazio, o backend usa apenas o Whisper local. Para ativar, o dono do serviço deve decidir explicitamente que o áudio pode ser enviado à Groq (terceiro): revisar privacidade, base legal, informação ao vendedor e retenção aplicável sob a LGPD antes de preencher a chave no `.env` privado. Nunca coloque a chave no repositório, em `NEXT_PUBLIC_*`, em mensagens de suporte ou em logs. Para desativar, remova ou esvazie `GROQ_API_KEY` e recrie o backend. O serviço Whisper local permanece no Compose como reserva. Em `TRANSCRIBER=mock`, a chave é ignorada e nenhuma chamada de transcrição sai para a rede.

Configuração: `GROQ_API_KEY` (obrigatória apenas para ativar), `GROQ_BASE_URL=https://api.groq.com/openai/v1`, `GROQ_MODEL=whisper-large-v3-turbo` e `GROQ_TIMEOUT=15s`. O backend envia WAV normalizado, `model`, `language=pt`, `response_format=json`, `temperature=0` e `Authorization: Bearer` para `POST /audio/transcriptions`. A [referência oficial da API](https://console.groq.com/docs/api-reference) e a [documentação de Speech to Text](https://console.groq.com/docs/speech-to-text), consultadas em **2026-12-14**, confirmam o endpoint completo `https://api.groq.com/openai/v1/audio/transcriptions`, os modelos multilíngues `whisper-large-v3-turbo` e `whisper-large-v3`, resposta JSON com `text` e uploads `flac`, `mp3`, `mp4`, `mpeg`, `mpga`, `m4a`, `ogg`, `wav` ou `webm`. O plano gratuito aceita até **25 MB** por arquivo; a documentação também indica 100 MB no plano Developer, mas anexos diretos permanecem limitados a 25 MB. O CocoCash aplica limites menores de duração e upload na própria API.

Na [tabela oficial de rate limits](https://console.groq.com/docs/rate-limits), consultada em **2026-12-14**, a aba de limites gratuitos exibia para ambos os modelos Whisper **10 requisições/minuto, 100/dia, 1.800 segundos de áudio/hora e 7.200/dia**. A Groq ressalva que há exceções e que os limites exatos da organização aparecem na página de limites da conta; confirme-os antes de ativar. Um 429 aciona a reserva local imediatamente; `Retry-After` é registrado apenas como duração operacional. Timeout, indisponibilidade e resposta inválida também acionam o Whisper local. Ausência de fala é resultado válido e não aciona reserva. Se ambos falharem, o backend retorna erro recuperável, sem inventar transcrição ou venda. A cadeia registra apenas provedor, resultado e duração, sem áudio, chave ou texto. O orçamento de transcrição é de até 75 s (Groq 15 s + local 60 s por padrão), subordinado ao prazo total de 100 s do envio de voz (D-17).

O teste `TestGroqRealIntegration` é opt-in: configure `GROQ_API_KEY` e `GROQ_INTEGRATION_WAV` com um WAV temporário fora do repositório e rode `go test ./internal/transcription -run TestGroqRealIntegration -v`. Sem chave, ele é ignorado. Testes com `httptest` verificam o contrato e a reserva sem usar conta real.

## Backup diário

O binário `/app/backup` usa `VACUUM INTO`, que cria um snapshot consistente mesmo com WAL e escrita concorrente. Ele verifica `PRAGMA integrity_check`, aplica permissão 0600 e remove apenas arquivos `cococash-YYYYMMDD-HHMMSS.db` mais antigos que `BACKUP_RETENTION_DAYS`. O diretório `/backups` tem permissão 0700. Execute manualmente com `scripts/backup.sh`; verifique um arquivo com `docker compose exec backend /app/backup verify /backups/cococash-YYYYMMDD-HHMMSS.db`.

Agende `scripts/backup.sh` diariamente no cron do host ou em um schedule do Dokploy, executado a partir do diretório do projeto. Exemplo de cron do host: `15 3 * * * cd /caminho/CocoCash && ./scripts/backup.sh >> /var/log/cococash-backup.log 2>&1`. Monitore exit code, espaço livre e presença de backups recentes. Copie snapshots periodicamente para armazenamento externo com acesso restrito e teste a recuperação. **Backups apenas na mesma VPS não cobrem perda da VPS.**

Para gerar e copiar o snapshot para fora da VPS no mesmo passo, configure no `.env` `BACKUP_REMOTE_TOOL=rclone` e `BACKUP_REMOTE_DEST=remote:path` ou `BACKUP_REMOTE_TOOL=rsync` e `BACKUP_REMOTE_DEST=user@host:/path`; rode `scripts/backup-offsite.sh` no cron. O script lê apenas essas duas chaves do `.env`; variáveis já exportadas no ambiente prevalecem. Configure e teste a autenticação do destino no host antes de agendar. Para verificar uma cópia baixada sem tocar nos volumes existentes, rode `scripts/test-restore.sh /caminho/snapshot.db /caminho/referencia.db`; use como referência um snapshot independente anterior à migração ou restauração. Ele restaura para um diretório temporário, verifica integridade e compara quantidade e soma das vendas por usuário e status, com consultas somente leitura. Bancos sem vendas falham, salvo quando `--allow-empty` for explicitado. `scripts/compare-sales.py ANTES.db DEPOIS.db` faz a mesma comparação direta. Confirme também a porta 3000: ela deve estar acessível ao proxy configurado e fechada para a internet quando ligada a `127.0.0.1`.

Para medir concorrência do Whisper na rede privada, configure `WHISPER_MEASURE_URL=http://<IP-privado>:8080/inference`, `WHISPER_MEASURE_WAV=/caminho/audio.wav` e `WHISPER_MEASURE_N=1` (um valor entre 1 e 32 por execução); execute `python3 scripts/measure-whisper.py` novamente para cada N desejado. Observe simultaneamente CPU e memória com `docker stats`; use áudios reais autorizados e ajuste limites e timeouts com os resultados da VPS.

## Restore e teste isolado

Primeiro teste a restauração em um projeto Compose isolado, com outro `COMPOSE_PROJECT_NAME`, outros volumes e outra porta frontend; não use os volumes de produção. Copie um snapshot conhecido para o volume `cococash-backups` desse projeto e rode `scripts/restore.sh cococash-YYYYMMDD-HHMMSS.db`. O script valida o snapshot, para o backend, copia o arquivo para `/data`, preserva o banco anterior e sidecars WAL/SHM com sufixo `pre-restore-<timestamp>`, sobe o backend e mostra o estado. Não remove volumes. Confirme login e dados esperados no projeto isolado antes de usar o procedimento em produção.

Em produção, planeje janela de manutenção, confirme snapshot adicional recente e execute o mesmo script a partir do diretório do projeto. O frontend pode mostrar erro durante a parada do backend; não permita novas gravações nesse intervalo. Se a cópia ou verificação falhar após a parada, o script interrompe antes de subir a API; investigue e recupere o banco preservado em `/data`. Nunca substitua um banco vivo com `cp` nem apague o volume para restaurar.

## Rollback e observabilidade

Antes de atualizar, registre a versão da imagem/commit e gere um backup. Para rollback de aplicação, volte o Compose à revisão anterior e faça `docker compose up -d --build`, respeitando compatibilidade de schema. Para rollback de dados, use o procedimento de restore após testar o snapshot em ambiente isolado. Observe `docker compose ps`, logs da API/Next e os healthchecks; os logs não devem conter áudio, transcrições completas, senhas ou tokens. Preserve o banco e o volume de backups em qualquer rollback.
