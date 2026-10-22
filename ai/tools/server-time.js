'use strict';

// Ferramenta inofensiva para validar o ciclo completo de tool calling.
// Nao acessa banco nem rede: apenas devolve a hora do servidor.
const { z } = require('zod');

const serverTimeTool = {
  name: 'get_server_time',
  description: 'Retorna a data e hora atuais do servidor (fuso America/Sao_Paulo).',

  // JSON Schema enviado ao LLM: nenhum argumento.
  parameters: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false
  },

  // Validacao Zod dos argumentos recebidos.
  schema: z.object({}).strict(),

  async handler() {
    const now = new Date();
    const TZ = 'America/Sao_Paulo';
    // "formatado" é a frase pronta em pt-BR: modelos pequenos erram ao reinterpretar
    // o timestamp ISO (ex.: confundir a hora "16" com o dia), então devolvemos o
    // texto final para o LLM apenas repetir, sem recalcular.
    return {
      timezone: TZ,
      timestamp: now.toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T'),
      formatado: new Intl.DateTimeFormat('pt-BR', {
        timeZone: TZ,
        dateStyle: 'full',
        timeStyle: 'medium'
      }).format(now),
      epoch: now.getTime()
    };
  }
};

module.exports = { serverTimeTool };
