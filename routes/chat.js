'use strict';

// Endpoint de chat com o assistente local (llamafile + tool calling).
// Montado sob /api em server.js, portanto ja exige sessao autenticada.
// E somente leitura: o agente so acessa ferramentas de inventario (allowlist).
const express = require('express');
const router  = express.Router();
const logger  = require('../config/logger');
const { runAgent } = require('../ai/agent');

router.post('/', async (req, res) => {
  const pergunta = req.body && typeof req.body.pergunta === 'string' ? req.body.pergunta.trim() : '';
  if (!pergunta) return res.status(400).json({ error: 'Pergunta vazia' });

  try {
    const r = await runAgent(pergunta, { usuario: req.user && req.user.login });
    res.json({ resposta: r.content, correlationId: r.correlationId, truncated: !!r.truncated });
  } catch (e) {
    // Falha de LLM (llamafile fora do ar, timeout): classifica e nao vaza detalhe tecnico.
    logger.error('chat', e.message, { Usuario: req.user && req.user.login });
    res.status(502).json({ error: 'O assistente esta indisponivel no momento. Tente novamente.' });
  }
});

module.exports = router;
