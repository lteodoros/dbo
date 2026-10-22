# Módulo `ai/` — chat com LLM local (llamafile) + tool calling

Assistente técnico de inventário que roda **localmente** em poemdb1v. O LLM
(um *llamafile* servindo API OpenAI-compatível) apenas **escolhe ferramentas** e
**interpreta resultados**; toda consulta é SQL determinístico e somente leitura
sobre as tabelas do DBO. Credenciais nunca são enviadas ao modelo.

## Arquivos

| Arquivo | Papel |
|---|---|
| `ai/llm-client.js` | Cliente OpenAI apontando para o llamafile (`LLAMAFILE_BASE_URL`, default `http://poemdb1v:11434/v1`) |
| `ai/system-prompt.js` | Regras do agente (anti-injection, somente leitura, resolução de ambiguidade) |
| `ai/agent.js` | **Loop de tool calling** — núcleo |
| `ai/tools/registry.js` | Allowlist + validação Zod dos argumentos |
| `ai/tools/server-time.js` | Ferramenta de exemplo `get_server_time` |
| `ai/tools/inventory.js` | Ferramentas de inventário (consultam `TB_BANCO`/`TB_SERVIDOR`/`TB_INSTANCIA` via `config/db.js`) |
| `routes/chat.js` | Endpoint `POST /api/chat` (autenticado, montado em `server.js`) |
| `scripts/test_chat.js` | Teste pela linha de comando (sem subir o Express) |

## Como o loop funciona (`agent.js`)

1. Monta `system + user` e chama `/v1/chat/completions` com a lista de `tools`.
2. Se o modelo responde `finish_reason: "tool_calls"`, para cada chamada:
   valida contra a allowlist e o schema Zod, executa com timeout e devolve o
   resultado como mensagem `role: "tool"`.
3. Repete até o modelo parar de pedir ferramentas (resposta final) ou atingir
   `LLM_MAX_TOOL_ITERATIONS`.

Erros de ferramenta (timeout, SQL, args inválidos) viram **dado estruturado**
para o modelo — nunca vazam stack trace nem credencial. Cada passo é auditado no
`logger` do projeto (`chat.tool`) com `correlationId`.

## Ferramentas de inventário

Apenas **duas** ferramentas expostas ao LLM — consolidadas de propósito, porque menos
opções parecidas = menos erro de escolha em modelos pequenos:

- `inventory_find(termo)` — localiza **um** alvo sem precisar saber se é banco ou servidor.
  Retorna `kind: "database"` (com `servers`), `kind: "server"` (com `databases`),
  `kind: "ambiguous"` (candidatos) ou `kind: "not_found"`.
  Cobre "onde está o X", "em qual servidor roda o X", "detalhes do X", "bancos do servidor Y".
- `inventory_list_databases({ambiente, empresa, servidor, limit})` — lista **vários** bancos com filtros.

> Inventário é **Oracle** (DBO - Oracle Assets); não há filtro de "tipo". As
> ferramentas de status Oracle/SQL Server (SQLcl MCP, DAB) são a fase 2 da proposta.

## Pré-requisitos

1. **Node.js 18+** no servidor (o pacote `openai` v4 exige 18+; confira com `node -v`).
2. Instalar as dependências novas:
   ```bash
   cd /packages/dbo && npm install        # instala openai e zod
   ```
3. **llamafile no ar em poemdb1v, porta 11434** (o default do llamafile é 8080):
   ```bash
   ./qwen3.5-4b.llamafile --server --host 127.0.0.1 --port 11434 --ctx-size 4096 --parallel 1
   ```
   Como o app roda no mesmo host, usar `--host 127.0.0.1` mantém a porta fora da rede.

## Variáveis de ambiente (todas com fallback)

```bash
LLAMAFILE_BASE_URL=http://poemdb1v:11434/v1   # ou http://127.0.0.1:11434/v1
LLAMAFILE_MODEL=qwen3.5-4b
LLM_TEMPERATURE=0.1
LLM_REQUEST_TIMEOUT_MS=120000
LLM_MAX_TOOL_ITERATIONS=5
MCP_TOOL_TIMEOUT_MS=30000
MCP_MAX_ROWS=200
```

## Testar

```bash
# linha de comando (não sobe o Express)
node scripts/test_chat.js "Em qual servidor esta o FINPRD?"
node scripts/test_chat.js "Liste os bancos de producao da Light SESA"

# via HTTP (com o app no ar e sessão autenticada)
curl -k -X POST https://localhost/api/chat \
  -H "Content-Type: application/json" \
  -b cookie.txt \
  -d '{"pergunta":"Que horas sao no servidor?"}'
```

## Próximos passos

- UI de chat no SPA (`public/js/app.js`) consumindo `POST /api/chat`.
- Ferramentas de status Oracle via SQLcl MCP e SQL Server via DAB (DEV/HML).
- Health checks determinísticos (`database.health_check`).
