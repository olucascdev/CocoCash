# Deploy e operação

O CocoCash usa dois containers novos: `frontend` (Next.js) e `backend` (Go). O Whisper.cpp é o serviço **já existente** na VPS. O Compose não cria nem modifica o Whisper. Não exponha a porta do backend, o volume SQLite ou o endpoint do Whisper na internet.

## Preparar o Dokploy

1. Configure um projeto Compose apontando para este repositório e `docker-compose.yml`. Crie um `.env` privado no diretório do projeto (ou configure as mesmas variáveis no Dokploy); não versione segredos. `backend` recebe `.env` via `env_file` e valida as variáveis ao iniciar. O frontend recebe apenas `BACKEND_INTERNAL_URL=http://backend:8080` em runtime.
2. Conecte o domínio HTTPS existente ao `frontend` na porta interna 3000. O Compose publica somente o frontend, por padrão em `127.0.0.1:3000`; ajuste `FRONTEND_BIND_ADDR` e `FRONTEND_PORT` se o proxy existente exigir outra ligação. Não publique a porta 8080. Se o proxy do Dokploy entrar pela rede Docker, anexe-o à rede do projeto ou use o roteamento nativo do Dokploy, sem abrir o backend.
3. Configure uma única origem pública em `APP_ORIGIN`, por exemplo `https://caixa.exemplo.com`. O Route Handler do Next repassa `/api/*` ao backend em `BACKEND_INTERNAL_URL` (D-01), mantendo cookies e CSRF na mesma origem. Alternativamente, o proxy existente pode rotear `/api/*` diretamente ao backend, preservando path, headers, uploads e cookies; teste essa opção antes de adotá-la.
4. Monte `cococash-data` em `/data` e `cococash-backups` em `/backups`, como no Compose. O backend roda como usuário não root e usa SQLite em `/data/cococash.db`. O volume de backup é separado do volume principal. A rede Docker é privada entre containers, mas permite saída do backend para o endereço privado do Whisper.
5. Faça o build e suba com `docker compose up -d --build`. Confirme `docker compose ps`, `docker compose logs --tail=100 backend` e `docker compose logs --tail=100 frontend`. O healthcheck HTTP do backend é `/healthz`; a saúde do Whisper é observada separadamente. Uma falha do Whisper não deve derrubar o restante da API.

### Variáveis

Use `.env.example` como lista de referência. Em produção, defina ao menos `APP_ENV=production`, `APP_ORIGIN` HTTPS, `JWT_SECRET` com pelo menos 32 bytes, `COOKIE_SECURE=true`, `TRANSCRIBER=whisper` e `WHISPER_BASE_URL` privado. `SQLITE_PATH=/data/cococash.db`, `APP_PORT=8080`, `APP_TIMEZONE=America/Sao_Paulo`, `WHISPER_INFERENCE_PATH=/inference`, `WHISPER_LANGUAGE=pt`, `WHISPER_TIMEOUT=60s`, `WHISPER_MAX_CONCURRENCY=1`, `WHISPER_QUEUE_WAIT=10s`, `MAX_AUDIO_BYTES=10485760`, `MAX_AUDIO_DURATION_SECONDS=15` e `MAX_SALE_CENTS=1000000` são valores iniciais. Ajuste após medição. `BACKUP_DIR=/backups` e `BACKUP_RETENTION_DAYS=7` controlam o backup. Nunca use `NEXT_PUBLIC_*` para segredos.

O Compose mantém uma réplica do backend. Não escale o backend nem compartilhe o arquivo SQLite entre hosts. Migrations são aplicadas pelo binário da API na inicialização; verifique logs e backups antes de atualizar, sem recriar o banco.

### Usuário inicial

Depois que o backend estiver saudável, execute `docker compose exec backend /app/admin create-user --email vendedor@exemplo.com --name 'Vendedor'`. A senha é lida do terminal sem eco e confirmada; não passe senha em argumento, variável de ambiente ou histórico. Para trocar: `docker compose exec backend /app/admin set-password --email vendedor@exemplo.com`.

## Whisper existente

Antes do primeiro deploy real, peça ao responsável pela VPS o endereço **privado**, path de inferência, versão do servidor, modelo multilíngue, autenticação necessária e limites. Inspecione configuração, logs e documentação do processo existente em modo leitura. Faça uma chamada de teste autorizada pela rede privada com um WAV de teste, verificando se aceita multipart `file`, `language=pt`, `response_format=json`, `temperature=0` e se responde JSON `{"text":"..."}`. Registre latência, timeout, tamanho máximo e formato aceito. A D-10 é hipótese até essa verificação; não altere, reinicie ou reinstale o serviço para fazê-la.

Teste também uma gravação no navegador do celular e a conversão FFmpeg para WAV PCM 16 kHz mono. Compare o timeout do Whisper com os timeouts do proxy e da API. Meça CPU, RAM e concorrência com áudio representativo antes de fixar limites de produção; os valores do Compose e do `.env.example` são ponto de partida, não uma garantia de capacidade. `TRANSCRIBER=mock` é apenas para desenvolvimento/testes e a API o rejeita em produção.

## Backup diário

O binário `/app/backup` usa `VACUUM INTO`, que cria um snapshot consistente mesmo com WAL e escrita concorrente. Ele verifica `PRAGMA integrity_check`, aplica permissão 0600 e remove apenas arquivos `cococash-YYYYMMDD-HHMMSS.db` mais antigos que `BACKUP_RETENTION_DAYS`. O diretório `/backups` tem permissão 0700. Execute manualmente com `scripts/backup.sh`; verifique um arquivo com `docker compose exec backend /app/backup verify /backups/cococash-YYYYMMDD-HHMMSS.db`.

Agende `scripts/backup.sh` diariamente no cron do host ou em um schedule do Dokploy, executado a partir do diretório do projeto. Exemplo de cron do host: `15 3 * * * cd /caminho/CocoCash && ./scripts/backup.sh >> /var/log/cococash-backup.log 2>&1`. Monitore exit code, espaço livre e presença de backups recentes. Copie snapshots periodicamente para armazenamento externo com acesso restrito e teste a recuperação. **Backups apenas na mesma VPS não cobrem perda da VPS.**

## Restore e teste isolado

Primeiro teste a restauração em um projeto Compose isolado, com outro `COMPOSE_PROJECT_NAME`, outros volumes e outra porta frontend; não use os volumes de produção. Copie um snapshot conhecido para o volume `cococash-backups` desse projeto e rode `scripts/restore.sh cococash-YYYYMMDD-HHMMSS.db`. O script valida o snapshot, para o backend, copia o arquivo para `/data`, preserva o banco anterior e sidecars WAL/SHM com sufixo `pre-restore-<timestamp>`, sobe o backend e mostra o estado. Não remove volumes. Confirme login e dados esperados no projeto isolado antes de usar o procedimento em produção.

Em produção, planeje janela de manutenção, confirme snapshot adicional recente e execute o mesmo script a partir do diretório do projeto. O frontend pode mostrar erro durante a parada do backend; não permita novas gravações nesse intervalo. Se a cópia ou verificação falhar após a parada, o script interrompe antes de subir a API; investigue e recupere o banco preservado em `/data`. Nunca substitua um banco vivo com `cp` nem apague o volume para restaurar.

## Rollback e observabilidade

Antes de atualizar, registre a versão da imagem/commit e gere um backup. Para rollback de aplicação, volte o Compose à revisão anterior e faça `docker compose up -d --build`, respeitando compatibilidade de schema. Para rollback de dados, use o procedimento de restore após testar o snapshot em ambiente isolado. Observe `docker compose ps`, logs da API/Next e os healthchecks; os logs não devem conter áudio, transcrições completas, senhas ou tokens. Preserve o banco e o volume de backups em qualquer rollback.
