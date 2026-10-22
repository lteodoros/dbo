'use strict';
// Teste do agente de chat (llamafile + tool calling) pela linha de comando.
// Nao sobe o servidor Express — chama runAgent() direto.
//
// Uso:
//   node scripts/test_chat.js "Em qual servidor esta o FINPRD?"
//   node scripts/test_chat.js "Que horas sao no servidor?"
//
// Requer o llamafile no ar (ver LLAMAFILE_BASE_URL, default http://poemdb1v:11434/v1)
// e, para as ferramentas de inventario, acesso ao Oracle do DBO (config/db.js).

process.env.TNS_ADMIN = require('path').join(__dirname, '..', 'config');

const { runAgent } = require('../ai/agent');
const { BASE_URL, MODEL } = require('../ai/llm-client');

const pergunta = process.argv.slice(2).join(' ') || 'Que horas sao no servidor?';

(async () => {
  console.log('LLM: ' + BASE_URL + ' (model=' + MODEL + ')');
  console.log('Pergunta: ' + pergunta + '\n');
  try {
    const r = await runAgent(pergunta, { usuario: 'teste-cli' });
    console.log('\n--- Resposta (correlationId=' + r.correlationId + ') ---');
    console.log(r.content);
  } catch (e) {
    console.error('FALHOU:', e.message);
    process.exit(1);
  }
})();
