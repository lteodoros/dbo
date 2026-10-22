'use strict';

// Orquestrador do agente: ciclo de mensagens, tool calls e resposta final.
//
// Fluxo:
//   user -> LLM -> (tool_calls?) -> executa ferramentas -> devolve resultados -> LLM -> ...
// repete ate o modelo parar de pedir ferramentas ou atingir o limite de iteracoes.
const crypto = require('crypto');
const logger = require('../config/logger');
const { llm, MODEL } = require('./llm-client');
const { SYSTEM_PROMPT } = require('./system-prompt');
const { getToolSpecs, executeTool } = require('./tools/registry');

const TEMPERATURE = Number(process.env.LLM_TEMPERATURE || 0.1);
const MAX_TOOL_ITERATIONS = Number(process.env.LLM_MAX_TOOL_ITERATIONS || 5);
const TOOL_TIMEOUT_MS = Number(process.env.MCP_TOOL_TIMEOUT_MS || 30000);

// Executa uma promise com timeout, sem deixar handler pendurado travar o agente.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout apos ' + ms + 'ms em ' + label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Remove campos sensiveis dos argumentos antes de logar.
function sanitize(args) {
  const out = {};
  Object.keys(args || {}).forEach((k) => {
    out[k] = /pass|senha|secret|token|cred/i.test(k) ? '***' : args[k];
  });
  return out;
}

// Executa uma unica tool call pedida pelo modelo, com log e tratamento de erro.
async function handleToolCall(call, ctx) {
  const name = call.function && call.function.name;
  const started = Date.now();

  let args;
  try {
    args = call.function && call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch (_) {
    logger.warn('chat.tool', 'Argumentos nao sao JSON valido', { Ferramenta: name, Correlacao: ctx.correlationId });
    return { ok: false, error: 'BAD_JSON', message: 'Argumentos nao sao JSON valido.' };
  }

  try {
    const result = await withTimeout(executeTool(name, args), TOOL_TIMEOUT_MS, name);
    logger.info('chat.tool', (result.ok ? 'OK' : result.error), {
      Usuario: ctx.usuario,
      Ferramenta: name,
      Args: JSON.stringify(sanitize(args)),
      Duracao: Date.now() - started + 'ms',
      Correlacao: ctx.correlationId
    });
    return result;
  } catch (err) {
    // Erro tecnico (timeout, excecao do handler): classifica, nao vaza stack ao LLM.
    logger.error('chat.tool', err.message, {
      Ferramenta: name,
      Duracao: Date.now() - started + 'ms',
      Correlacao: ctx.correlationId
    });
    return { ok: false, error: 'TOOL_EXECUTION_ERROR', message: 'Falha ao executar a ferramenta.' };
  }
}

// Extrai a tabela ja formatada do resultado de uma ferramenta e a acumula (com um
// titulo deterministico), sem depender do LLM. Dedup por bloco identico.
function coletarTabela(nome, result, tabelas) {
  if (!result || !result.ok || !result.data || !result.data.tabela) return;
  const d = result.data;
  let titulo = '';
  if (nome === 'inventory_find') {
    titulo = d.kind === 'server'
      ? 'Bancos no servidor ' + d.alvo + ':'
      : 'Banco ' + d.alvo + ' - servidores e instancias:';
  } else if (nome === 'inventory_list_databases') {
    titulo = 'Bancos encontrados' + (typeof d.count === 'number' ? ' (' + d.count + ')' : '') + ':';
  }
  const bloco = (titulo ? titulo + '\n' : '') + d.tabela;
  if (!tabelas.includes(bloco)) tabelas.push(bloco);
}

// Ponto de entrada: recebe a pergunta do usuario e devolve a resposta final.
async function runAgent(userMessage, opts) {
  opts = opts || {};
  const ctx = {
    correlationId: opts.correlationId || crypto.randomUUID(),
    usuario: opts.usuario || 'desconhecido'
  };

  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
  if (Array.isArray(opts.history)) messages.push(...opts.history);
  messages.push({ role: 'user', content: userMessage });

  const tools = getToolSpecs();

  // Tabelas deterministicas coletadas das ferramentas. O modelo pequeno nao ecoa a
  // tabela monoespaco de forma confiavel (reformata em lista, perde colunas), entao o
  // agente injeta a tabela diretamente na resposta final quando ela existir.
  const tabelas = [];

  for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
    const completion = await llm.chat.completions.create({
      model: MODEL,
      temperature: TEMPERATURE,
      messages: messages,
      tools: tools,
      tool_choice: 'auto'
    });

    const choice = completion.choices[0];
    const msg = choice.message;
    messages.push(msg);

    // Sem mais ferramentas: temos a resposta final.
    if (choice.finish_reason !== 'tool_calls' || !(msg.tool_calls && msg.tool_calls.length)) {
      // Se alguma ferramenta produziu tabela, ela E a resposta (deterministica);
      // caso contrario (ambiguo, nao encontrado, hora, erro), usa o texto do modelo.
      const content = tabelas.length ? tabelas.join('\n\n') : (msg.content || '');
      return { content, correlationId: ctx.correlationId, messages: messages };
    }

    // Executa todas as ferramentas pedidas e devolve cada resultado como role:"tool".
    for (const call of msg.tool_calls) {
      const result = await handleToolCall(call, ctx);
      coletarTabela(call.function && call.function.name, result, tabelas);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }

  // Esgotou o limite de iteracoes: se ja temos tabela(s), entrega-as; senao, avisa.
  logger.warn('chat', 'Limite de iteracoes atingido', { Correlacao: ctx.correlationId });
  return {
    content: tabelas.length
      ? tabelas.join('\n\n')
      : 'Nao consegui concluir a solicitacao dentro do limite de passos. Tente reformular a pergunta.',
    correlationId: ctx.correlationId,
    messages: messages,
    truncated: true
  };
}

module.exports = { runAgent };
