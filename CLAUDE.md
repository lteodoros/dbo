# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Executar o projeto

```bash
npm start          # desenvolvimento — HTTP na porta 3000 (sem certificado SSL)
sudo npm start     # produção — HTTPS 443 + redirect HTTP 80 (requer config/server.key e config/server.crt)
```

Em produção o processo é gerenciado por PM2:
```bash
sudo pm2 start /packages/dbo/server.js --name dbo
sudo pm2 restart dbo
sudo pm2 logs dbo --lines 50
```

O log da aplicação fica em `/packages/dbo/logs/alert.log`.

**Variáveis de ambiente** (opcionais — têm fallback embutido em `config/db.js`):
- `DB_USER`, `DB_PASS`, `DB_CONNECT_STRING` — credenciais Oracle
- `AUTH_MODE` — `AD` (padrão, Active Directory/LDAP) ou `SAML` (SSO NAM legado). Sobrescreve `config/auth.json`.
- `SESSION_SECRET` — secret da sessão HTTP (deve ser definido em produção)
- `HTTPS_PORT` (padrão 443), `PORT` (padrão 80 com HTTPS, 3000 sem)

## Arquitetura

### Inicialização (`server.js`)

`server.js` detecta automaticamente se existem `config/server.key` e `config/server.crt`:
- **Com certificado:** sobe HTTPS na 443 + servidor HTTP na 80 que redireciona para HTTPS.
- **Sem certificado:** HTTP simples na 3000 (desenvolvimento).

O `sudo` é necessário em produção para abrir as portas 80 e 443. O `ORACLE_HOME` é definido em `config/db.js` antes do `initOracleClient` para garantir funcionamento quando rodado como root.

### Oracle (`config/db.js`)

- Cliente inicializado via `oracledb.initOracleClient({ libDir: '/u01/app/oracle/product/19.0.0/dbhome_1/lib' })`.
- `ORACLE_HOME` definido em código para `/u01/app/oracle/product/19.0.0/dbhome_1` se ausente no ambiente.
- `TNS_ADMIN` apontado para `./config` em `server.js` antes de qualquer `require`.
- Toda execução SQL usa `db.execute(sql, binds, opts)` — conexões abertas e fechadas por chamada, sem pool persistente.

### Rotas backend

| Arquivo | Prefixo | Responsabilidade |
|---|---|---|
| `routes/auth.js` | `/auth` | Login AD via LDAP (ativo); SAML SSO (legado, desativado); logout |
| `routes/base.js` | `/api` | Dashboard, diagnóstico, listas estáticas, inventário, lookups de FK |
| `routes/entities.js` | `/api/:entidade` | Instâncias dos roteadores CRUD via `buildRouter()` |
| `routes/crud.js` | — | Fábrica `buildRouter(opts)` usada por entities.js |
| `routes/visao.js` | `/api/visao` | Consultas relacionais multi-tabela |
| `routes/ssh.js` | `/api/ssh` | Execução remota via SSH (`check_servidor.sh`) |
| `routes/descoberta.js` | `/api/descoberta` | Discovery de instâncias Oracle via SSH + `check_banco.sh` |
| `routes/monitoracao.js` | `/api/monitoracao` | SSE com teste de conectividade Oracle em tempo real |
| `routes/operacao.js` | `/api/operacao` | Operações DBA nível 1 (admin ou DBA): avaliação de espaço, crescimento AWR, ajuste de tablespaces, start/stop de banco |

### CRUD genérico (`routes/crud.js` + `routes/entities.js`)

`buildRouter({ table, pk, columns, listSql, deleteFn })` gera um Express Router com GET/POST/PUT/DELETE padrão:
- **PK:** gerada pela sequence `SEQ_{TABLE}`.
- **Exclusão:** soft delete via `DATA_DESATIVACAO = SYSDATE`; nunca `DELETE`.
- **Listagem:** sempre filtra `DATA_DESATIVACAO IS NULL`.
- **`deleteFn` customizado:** usado em `servidor`, `banco` e `acesso` para lidar com cascade opcional de entidades dependentes (RAC, software, senha, instâncias). A UI pergunta ao usuário e envia flags `cascade_*` no body do DELETE.
- **`/:id/dependencias`:** endpoint extra em `servidor`, `banco` e `acesso` que informa quais entidades dependentes seriam cascateadas.

### Operação DBA nível 1 (`routes/operacao.js`)

Montado com `requireOperacao` em `server.js` — **admin ou DBA** (bloqueado para o perfil Leitura, inclusive no backend → 403). Usa **dois canais**: **Canal A** (`oracledb` direto na instância, `buildConnStr()` por SID) para avaliação de espaço (read-only) e DDL de tablespace; **Canal B** (SSH + `sqlplus / as sysdba`) para start/stop. Toda operação é auditada em `TB_OPERACAO_LOG` (tolera ausência da tabela).

**Canal A** — usuário padrão `SYSTEM`; a senha vem de `tb_senha` (via FK do banco), do módulo de Acessos (banco+usuário) ou de um fallback digitado. `SYS` conecta como `SYSDBA`.

**Canal B** — start/stop **não** funcionam por conexão SQL remota (o serviço não fica registrado no listener com o banco down), então rodam no **próprio servidor** via SSH (autenticação por SO — chave `id_ed25519`, usuário `oracle` no grupo dba). Nenhuma senha Oracle trafega.

Endpoints (todos `POST /:codInstancia`):
- **`/espaco`** — (Canal A) avaliação de espaço por tablespace (`config/op_espaco.sql`) + crescimento diário via AWR (`config/op_crescimento.sql`) + dias de retenção do AWR.
- **`/datafiles`** — (Canal A) datafiles de uma tablespace (para o painel de ajuste).
- **`/tablespace`** — (Canal A) ações `RESIZE` | `AUTOEXTEND` | `ADD_DATAFILE`. Defesa contra injeção em DDL: `validaIdent()` para identificadores, `resolverDatafile()` resolve o nome real pelo `file_id` (nunca confia na string do cliente), tamanhos via `intPos()`.
- **`/fs`** — (Canal B) **Continuidade**: ocupação dos file systems dos softwares Oracle (banco + grid) no servidor. Sobe `config/op_fs.sh` via SFTP (`sshRunScript` + wrapper csh-safe), que descobre os `ORACLE_HOME` pelo oratab (entradas `+...` = GRID, demais = DB), roda `df` **ajustado por SO** (Linux `df -Pk`; Solaris `df -k`; **AIX `df -k`** — colunas diferentes, mostra *Free*, então `usado = total − free`) e emite um JSON por home. O backend **agrupa por mount** (um FS pode ter vários homes) e devolve `{os, servidor, filesystems:[{fs,mount,tipo,total_kb,used_kb,avail_kb,pct,homes[]}]}`. Read-only, não auditado. Frontend renderiza igual à avaliação de tablespaces (GB + barra de % com cor por faixa).
- **`/power`** — (Canal B) `STATUS` (avalia ativa/inativa) | `START` (STARTUP) | `STOP` (SHUTDOWN IMMEDIATE). Sobe `config/op_power.sh` via SFTP e o executa com o wrapper csh-safe (`/bin/sh -c '...'`, ver [[gotcha-shell-login-csh]]). Os valores (`ACAO`/`ORACLE_SID`/`ORACLE_HOME`) são **validados** (`validaIdent`/`validaHome`) e injetados por placeholder — nunca interpolados no shell. O `ORACLE_HOME` é **opcional**: se o banco não tiver `oracle_home` cadastrado, o `op_power.sh` o resolve pelo `oratab` do servidor (por SID), como a Descoberta. Retorna `{ok, ativo, status, saida}` (`ativo` = há `v$instance.status`). `STOP` exige `confirmacao` = nome da instância (defesa em profundidade, além da confirmação por digitação na UI). `STATUS` é read-only e **não** é auditado. Timeout de 180 s (startup/shutdown podem demorar). Na UI, a seção **Disponibilidade** chama `STATUS` no botão "Avaliar" e então exibe **só** a ação cabível (Ativa → Parar; Inativa → Iniciar).

**Unidades:** a avaliação de espaço é **coletada em MB** no SQL, mas **exibida em GB** no frontend (`_opGb()` converte MB→GB, 2 casas). As operações de datafile (RESIZE/autoextend/add) permanecem **em MB** — são entradas dos comandos `ALTER`, informadas em MB pelo DBA.

**Crescimento AWR (`op_crescimento.sql`):** abaixo da lista de tablespaces, a seção *"Média da Variação de Ocupação — Dados dos Últimos N Dias"* mostra o crescimento médio diário de alocação/uso por tablespace, comparando o snapshot AWR mais antigo com o mais recente. O `N` do título é **dinâmico**, vindo da retenção do AWR (`EXTRACT(DAY FROM retention) FROM dba_hist_wr_control`) — quanto maior a retenção, maior o horizonte. Requer **Diagnostics Pack** (usa `dba_hist_*`). É **resiliente**: roda em `try/catch` próprio com `conn.callTimeout`, então se o AWR/licença/privilégio faltar (ou faltarem snapshots), a avaliação de espaço continua funcionando e a seção exibe um aviso (`crescimento_erro`). Valores já vêm em GB do SQL → formatados com `_opFmtGb()` (sem dividir por 1024, ao contrário de `_opGb`).

**SQL em arquivos:** `op_espaco.sql` e `op_crescimento.sql` são lidos **no boot** (topo de `operacao.js`) — alterá-los exige `pm2 restart`. Já os `*.sh` do Canal B (`op_power.sh`, `op_fs.sh`) são lidos **por request**, então edições valem sem restart.

### Autenticação e sessão (`routes/auth.js`)

Há **dois modos** de autenticação, selecionados por `AUTH_MODE` (env) → `config/auth.json` (`mode`) → fallback `AD`:

- **`AD` (ATIVO)** — Active Directory via **LDAP** (`ldapjs`). O usuário informa ID de rede + senha na tela de login; o backend faz `bind` no AD (`POST /auth/login` com JSON `{usuario, senha}`). Configuração em `config/ad.json` (não versionado; há `config/ad.json.example`). O `bind` usa o UPN (`usuario@domainSuffix`) quando o usuário digita só o ID; após autenticar, busca atributos (e-mail, nome, grupos) — com a conta de serviço `bindDN` se configurada, senão com a própria conexão autenticada (self-read). Defesa contra LDAP injection via `escapeFiltro()`.
- **`SAML` (LEGADO/DESATIVADO)** — SSO NAM com `@node-saml/passport-saml`. O código permanece **intacto**, mas só é ativado quando `AUTH_MODE=SAML`. Com o modo AD, as rotas `/auth/saml*` respondem `503`. **Reativar:** `AUTH_MODE=SAML` (ou `"mode":"SAML"` em `config/auth.json`) + `config/saml.json`.

Rotas:
- `POST /auth/login` — **modo AD:** valida `{usuario, senha}` no AD e cria a sessão; **modo SAML:** inicia o SSO com `login_hint`.
- `GET /auth/logout` — encerra a sessão local.
- `GET /auth/saml`, `POST /auth/saml/callback`, `GET /auth/saml/metadata` — só funcionais em modo SAML; senão `503`.
- `GET /api/me` — retorna `{ autenticado, login, nome, isAdmin, isDBA, perfil, authMode }` (definido em `server.js`). O frontend usa `authMode` para decidir a tela de login (formulário usuário/senha em AD; botão SSO em SAML).

Perfis (comuns aos dois modos) por `config/listas.json`: `Administrador` (acesso total) e `DBA` (criar/editar/descoberta, sem excluir/senhas). `resolverPerfil()` compara os candidatos (e-mail e/ou ID de rede) contra as listas e deriva `{ login, usuario, nome, isAdmin, isDBA, perfil }` (`perfil` = `ADMIN` | `DBA` | `LEITURA`; admin tem precedência). A sessão (`express-session`) dura 8h.

### Permissões no frontend

`_permissoes` em `public/js/app.js` é inicializado como somente leitura e elevado conforme o `perfil` retornado por `GET /api/me`:
- **Admin (`isAdmin`):** `criar`, `editar`, `excluir`, `descoberta`, `senhas` = true.
- **DBA (`isDBA`):** `criar`, `editar`, `descoberta` = true; `excluir` e `senhas` = false.
- **Demais (LEITURA):** somente leitura, sem botões de edição.

Na prática, os únicos gates funcionais no `app.js` são `_permissoes.criar` / `.editar` / `.excluir` (botões Novo/Editar/Excluir/Re-Check/Atualizar). O acesso às telas restritas é controlado pela **visibilidade do menu**:
- **`.nav-admin`** (oculta por CSS; revelada via JS só para admin): Acessos, Senhas, Usuários, Softwares.
- **`.nav-dba`** (oculta por CSS; revelada para admin **ou** DBA): Descoberta, Monitoração, Operação.

Enforcement de backend só existe em `/api/operacao` (`requireOperacao` — admin ou DBA); o restante do CRUD é apenas autenticado — as restrições de perfil (ex.: DBA sem excluir) são aplicadas na UI.

### Frontend (SPA vanilla JS)

`public/js/app.js` (~2800 linhas) sem framework. Pontos críticos:
- `init()` — primeira chamada; verifica `/api/me`, atualiza `_permissoes`, sidebar e topbar antes de carregar dados.
- `navigate(page)` — troca de página e carrega dados.
- `api(path, opts)` — wrapper de `fetch` com toast em erro.
- `renderTableF(cols, rowStrings)` — tabelas com filtros inline no `<thead>`.
- `lists` / `lookups` — dados estáticos e FKs carregados na inicialização.

Toda filtragem é client-side; não há paginação server-side.

### Arquivos de configuração não versionados

| Arquivo | Conteúdo |
|---|---|
| `config/auth.json` | `mode`: `AD` (ativo) ou `SAML` (legado). Sobrescrito por `AUTH_MODE`. |
| `config/ad.json` | AD/LDAP: url (endereço:porta), searchBase, domainSuffix, loginAttribute, emailAttribute, bindDN/bindPassword (opcional), tlsRejectUnauthorized, timeout. Template em `config/ad.json.example`. |
| `config/saml.json` | (legado) entryPoint, issuer, callbackUrl, certPath, spKeyPath, spCertPath, loginAttribute |
| `config/signing_*.pem` | Certificado X.509 de assinatura do IdP (NAM) |
| `config/sp-key.pem` | Chave privada do SP |
| `config/sp-cert.pem` | Certificado do SP |
| `config/server.key` | Chave privada TLS do servidor |
| `config/server.crt` | Certificado TLS do servidor (emitido pela `LightSubCA`) |
| `config/db.js` | Configuração de conexão Oracle |

### Convenções

- **Nomes em português** em todo o código (colunas Oracle, variáveis JS, rotas, labels da UI).
- **Inferência de ambiente:** nome do banco infere PRD/HML/DEV/TST (`px/prd` → PRD, `hx/hml` → HML, `dx/dev` → DEV).
- **SSH:** autenticação por chave ed25519 (`/home/oracle/.ssh/id_ed25519`) com fallback para senha. `serverHostKey` usa o conjunto amplo do OpenSSH (`ssh-ed25519`, `ecdsa-sha2-nistp256/384/521`, `rsa-sha2-512/256`, `ssh-rsa`) — o `ssh2` em produção é 1.17.0 e suporta todos. Incluir `ssh-ed25519` é **obrigatório** para servidores Solaris 11.4+ (ex.: ssacpdb1), cujo OpenSSH só oferece ed25519/rsa e recusa `ssh-rsa` (SHA-1); sem ele o handshake falha com "no matching host key format". Mesma lista replicada em `descoberta.js`, `ssh.js`, `operacao.js` e nos scripts `coleta_espaco.js`/`diagnostico_remoto.js`.
- **SSE (monitoração):** timeout Oracle de 10s via `config/sqlnet.ora`, timeout node de 12s.
