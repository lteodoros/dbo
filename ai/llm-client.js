'use strict';

// Comunicacao exclusiva com o llamafile (API OpenAI-compativel).
// O llamafile roda no servidor poemdb1v, na porta 11434 (default do llamafile e 8080;
// suba com --port 11434). Se o app roda no mesmo host, prefira --host 127.0.0.1 e
// use LLAMAFILE_BASE_URL=http://127.0.0.1:11434/v1 para nao expor a porta na rede.
const OpenAI = require('openai');

const BASE_URL = process.env.LLAMAFILE_BASE_URL || 'http://poemdb1v:11434/v1';

// O llamafile serve o modelo carregado no startup; o campo "model" e so um rotulo.
const MODEL = process.env.LLAMAFILE_MODEL || 'qwen3.5-4b';

const REQUEST_TIMEOUT_MS = Number(process.env.LLM_REQUEST_TIMEOUT_MS || 120000);

const llm = new OpenAI({
  baseURL: BASE_URL,
  apiKey: 'sk-no-key-required', // llamafile nao exige chave
  timeout: REQUEST_TIMEOUT_MS,
  maxRetries: 0 // o loop do agente controla as tentativas; evita re-executar tool calls
});

module.exports = { llm, BASE_URL, MODEL, REQUEST_TIMEOUT_MS };
