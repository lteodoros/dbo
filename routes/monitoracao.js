'use strict';

const express  = require('express');
const router   = express.Router();
const db       = require('../config/db');
const oracledb = require('oracledb');
const logger   = require('../config/logger');

const TIMEOUT_MS   = 12000;   // safety net — sqlnet.ora dispara em 10 s antes deste
const BATCH_LIMITE = 5;

// status que representam alarme real (instância com problema)
var STATUS_ALARME = { INACESSIVEL:1, TIMEOUT:1, SEM_LISTENER:1, TNS_INVALIDO:1, CREDENCIAL_INVALIDA:1, SEM_SENHA:1, DESCONHECIDO:1 };

// lista plana: banco + instância + servidor (dados para montar connect string)
router.get('/lista', async (req, res) => {
  try {
    const r = await db.execute(`
      SELECT
        b.cod_banco,
        b.nome_banco,
        b.db_unique_name,
        b.empresa,
        b.ambiente,
        b.alias_dns,
        b.porta_listener,
        i.cod_instancia,
        i.nome_instancia,
        s.cod_servidor,
        s.nome_servidor,
        s.ip,
        sw.nome_software AS software_db
      FROM tb_banco    b
      JOIN tb_instancia i  ON i.fk_cod_banco   = b.cod_banco
      JOIN tb_servidor  s  ON s.cod_servidor    = i.fk_cod_servidor
      LEFT JOIN tb_software sw ON sw.cod_software = b.fk_cod_software
      WHERE b.data_desativacao IS NULL
      ORDER BY b.nome_banco, i.nome_instancia
    `);
    res.json(r.rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// verifica status via oracledb, transmitindo resultados em tempo real (SSE)
// body: { usuario: 'SYSTEM', senha: '...' (fallback opcional) }
router.post('/checar', async function(req, res) {
  var usuario       = (req.body.usuario    || 'SYSTEM').trim();
  var senhaFallback = (req.body.senha      || '').trim() || null;
  var idsPermitidos = Array.isArray(req.body.instancias) ? req.body.instancias.map(Number) : null;

  // cabeçalhos SSE
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.flushHeaders();

  function enviar(obj) {
    if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\n\n');
  }

  var cancelado = false;
  res.on('close', function() { cancelado = true; });

  // buscar instâncias com dados de conexão e senha cadastrada
  var instancias;
  try {
    var rInst = await db.execute(`
      SELECT
        i.cod_instancia,
        i.nome_instancia,
        b.nome_banco,
        b.alias_dns,
        b.porta_listener,
        s.nome_servidor,
        s.ip,
        sn.senha_encriptada,
        (SELECT sa.senha_encriptada
         FROM tb_acesso a
         JOIN tb_usuario u  ON u.cod_usuario = a.fk_cod_usuario
         JOIN tb_senha   sa ON sa.cod_senha  = a.fk_cod_senha
         WHERE a.fk_cod_banco = b.cod_banco
           AND UPPER(u.nome_usuario) = UPPER(:1)
           AND a.data_desativacao IS NULL AND sa.data_desativacao IS NULL
           AND ROWNUM = 1) AS senha_acesso
      FROM tb_banco    b
      JOIN tb_instancia i  ON i.fk_cod_banco  = b.cod_banco
      JOIN tb_servidor  s  ON s.cod_servidor  = i.fk_cod_servidor
      LEFT JOIN tb_senha sn ON sn.cod_senha   = b.fk_cod_senha
      WHERE b.data_desativacao IS NULL
      ORDER BY b.nome_banco, i.nome_instancia
    `, [usuario]);
    instancias = rInst.rows;
    if (idsPermitidos && idsPermitidos.length) {
      instancias = instancias.filter(function(i) { return idsPermitidos.includes(i.COD_INSTANCIA); });
    }
  } catch(e) {
    enviar({ tipo: 'erro', mensagem: 'Erro ao consultar instâncias: ' + e.message });
    return res.end();
  }

  var total = instancias.length;
  enviar({ tipo: 'inicio', total: total });

  if (!total) {
    enviar({ tipo: 'fim', feitos: 0, total: 0 });
    return res.end();
  }

  function buildConnStr(inst) {
    var host  = inst.ALIAS_DNS || inst.IP || inst.NOME_SERVIDOR;
    var porta = inst.PORTA_LISTENER || 1521;
    var sid   = inst.NOME_INSTANCIA;
    return '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=' + host + ')(PORT=' + porta + '))(CONNECT_DATA=(SID=' + sid + ')))';
  }

  async function tentarConexao(inst, senha) {
    var conn;
    try {
      var opts = { user: usuario, password: senha, connectString: buildConnStr(inst) };
      // SYS só conecta como SYSDBA (ORA-28009)
      if (String(usuario).trim().toUpperCase() === 'SYS') opts.privilege = oracledb.SYSDBA;
      conn = await Promise.race([
        oracledb.getConnection(opts),
        new Promise(function(_, rej){ setTimeout(function(){ rej(new Error('TIMEOUT')); }, TIMEOUT_MS); })
      ]);
      var r   = await conn.execute('SELECT i.status AS inst_status, d.open_mode FROM v$instance i, v$database d');
      var row = r.rows[0] || {};
      return {
        cod_instancia:  inst.COD_INSTANCIA,
        nome_instancia: inst.NOME_INSTANCIA,
        inst_status:    row.INST_STATUS || 'DESCONHECIDO',
        open_mode:      row.OPEN_MODE   || ''
      };
    } catch(e) {
      var msg    = e.message || '';
      var status = msg === 'TIMEOUT'             ? 'TIMEOUT'
                 : msg.indexOf('ORA-01017') >= 0 ? 'CREDENCIAL_INVALIDA'
                 : msg.indexOf('ORA-12541') >= 0 ? 'SEM_LISTENER'
                 : msg.indexOf('ORA-12170') >= 0 ? 'TIMEOUT'
                 : msg.indexOf('ORA-12154') >= 0 ? 'TNS_INVALIDO'
                 : 'INACESSIVEL';
      return { cod_instancia: inst.COD_INSTANCIA, nome_instancia: inst.NOME_INSTANCIA, inst_status: status, open_mode: '' };
    } finally {
      if (conn) { try { await conn.close(); } catch(e2) {} }
    }
  }

  async function checarUma(inst) {
    // candidatas em ordem de prioridade: 1) senha DIGITADA no campo 2) Acesso (banco+usuário) 3) senha do banco
    var candidatas = [];
    [senhaFallback, inst.SENHA_ACESSO, inst.SENHA_ENCRIPTADA].forEach(function(s) {
      if (s && candidatas.indexOf(s) < 0) candidatas.push(s);
    });

    if (!candidatas.length)
      return { cod_instancia: inst.COD_INSTANCIA, nome_instancia: inst.NOME_INSTANCIA, inst_status: 'SEM_SENHA', open_mode: '' };

    // tenta cada senha; para em qualquer resultado que NÃO seja credencial inválida
    // (TIMEOUT/SEM_LISTENER/etc. são conclusivos e não adianta tentar outra senha)
    var ultima = null;
    for (var k = 0; k < candidatas.length; k++) {
      ultima = await tentarConexao(inst, candidatas[k]);
      if (ultima.inst_status !== 'CREDENCIAL_INVALIDA') return ultima;
    }
    return ultima;   // todas as senhas deram credencial inválida
  }

  var fila   = instancias.slice();
  var feitos = 0;

  while (fila.length && !cancelado) {
    var lote       = fila.splice(0, BATCH_LIMITE);
    var resultados = await Promise.all(lote.map(checarUma));
    feitos += resultados.length;
    resultados.forEach(function(r) {
      if (STATUS_ALARME[r.inst_status]) {
        var inst = instancias.find(function(i) { return i.COD_INSTANCIA === r.cod_instancia; }) || {};
        logger.warn('monitoracao', r.inst_status + ' — ' + r.nome_instancia, {
          'Banco':    inst.NOME_BANCO || '—',
          'Servidor': inst.NOME_SERVIDOR || inst.IP || '—',
          'Usuário':  usuario
        });
      }
      enviar({
        tipo:           'resultado',
        feitos:         feitos,
        total:          total,
        cod_instancia:  r.cod_instancia,
        nome_instancia: r.nome_instancia,
        inst_status:    r.inst_status,
        open_mode:      r.open_mode
      });
    });
  }

  enviar({ tipo: cancelado ? 'cancelado' : 'fim', feitos: feitos, total: total });
  res.end();
});

module.exports = router;
