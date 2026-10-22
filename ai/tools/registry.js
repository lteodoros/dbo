'use strict';

// Catalogo (allowlist) das ferramentas disponiveis para o LLM.
// Uma ferramenta so pode ser chamada se estiver registrada aqui.
// Cada ferramenta declara:
//   - parameters: JSON Schema enviado ao LLM (formato OpenAI)
//   - schema:     validador Zod aplicado aos argumentos ANTES de executar
//   - handler:    funcao que de fato executa (deterministica, somente leitura)
const { serverTimeTool } = require('./server-time');
const inventoryTools = require('./inventory');

const tools = new Map();

function registerTool(tool) {
  if (tools.has(tool.name)) throw new Error('Ferramenta duplicada: ' + tool.name);
  tools.set(tool.name, tool);
}

// Ferramentas registradas (adicione Oracle/SQL Server MCP aqui futuramente).
registerTool(serverTimeTool);
inventoryTools.forEach(registerTool);

// Especificacoes no formato esperado pela API OpenAI (campo "tools").
function getToolSpecs() {
  return [...tools.values()].map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }));
}

// Executa uma ferramenta validando a allowlist e os argumentos.
// Nunca lanca: devolve sempre um objeto estruturado (sucesso ou erro),
// para que o erro vire dado para o LLM e nunca vaze stack trace / credencial.
async function executeTool(name, rawArgs) {
  const tool = tools.get(name);
  if (!tool) {
    return { ok: false, error: 'TOOL_NOT_ALLOWED', message: 'Ferramenta nao disponivel: ' + name };
  }

  const parsed = tool.schema.safeParse(rawArgs || {});
  if (!parsed.success) {
    return {
      ok: false,
      error: 'INVALID_ARGS',
      message: 'Argumentos invalidos para a ferramenta.',
      details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    };
  }

  const data = await tool.handler(parsed.data);
  return { ok: true, data };
}

module.exports = { registerTool, getToolSpecs, executeTool };
