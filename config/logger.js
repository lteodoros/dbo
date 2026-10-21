'use strict';

const fs   = require('fs');
const path = require('path');

const LOG_DIR  = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'alert.log');

try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch(_) {}

// Rotação diária: renomeia alert.log para alert_YYYY-MM-DD.log se a data mudou
function rotateDiario() {
  try {
    if (!fs.existsSync(LOG_FILE)) return;
    var stat  = fs.statSync(LOG_FILE);
    var hoje  = new Date().toISOString().slice(0, 10);
    var modif = stat.mtime.toISOString().slice(0, 10);
    if (modif !== hoje)
      fs.renameSync(LOG_FILE, path.join(LOG_DIR, 'alert_' + modif + '.log'));
  } catch(_) {}
}

rotateDiario();

var DIAS   = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
var MESES  = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function dataFmt() {
  var d   = new Date();
  var pad = function(n) { return String(n).padStart(2, '0'); };
  return DIAS[d.getDay()]  + ' ' + MESES[d.getMonth()] + ' ' +
         pad(d.getDate())  + ' ' +
         pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
         ' ' + d.getFullYear();
}

function escrever(nivel, contexto, mensagem, detalhe) {
  var linhas = [
    dataFmt(),
    '[' + nivel + '] [' + contexto + '] ' + mensagem
  ];
  if (detalhe && typeof detalhe === 'object') {
    Object.keys(detalhe).forEach(function(k) {
      var v = detalhe[k];
      if (v !== undefined && v !== null && v !== '')
        linhas.push('        ' + k + ': ' + v);
    });
  }
  linhas.push('');
  var bloco = linhas.join('\n') + '\n';
  try { fs.appendFileSync(LOG_FILE, bloco); } catch(_) {}
  process.stderr.write(bloco);
}

module.exports = {
  error: function(contexto, mensagem, detalhe) { escrever('ERROR',  contexto, mensagem, detalhe); },
  warn:  function(contexto, mensagem, detalhe) { escrever('ALERTA', contexto, mensagem, detalhe); },
  info:  function(contexto, mensagem, detalhe) { escrever('INFO',   contexto, mensagem, detalhe); },
  LOG_FILE: LOG_FILE
};
