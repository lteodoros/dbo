'use strict';

const express  = require('express');
const oracledb = require('oracledb');
const Client   = require('ssh2').Client;
const fs       = require('fs');
const path     = require('path');
const db       = require('../config/db');
const logger   = require('../config/logger');

const router = express.Router();

// scripts do Canal B (SSH). Lidos POR REQUEST (não no boot) para que edições valham
// sem pm2 restart — igual descoberta/ssh.
const OP_POWER_SCRIPT = path.join(__dirname, '../config/op_power.sh');   // start/stop
const OP_FS_SCRIPT    = path.join(__dirname, '../config/op_fs.sh');      // file systems (df)

// SQL de avaliação de espaço (sem ';' final para o oracledb)
const SQL_ESPACO = fs.readFileSync(path.join(__dirname, '../config/op_espaco.sql'), 'utf8')
  .replace(/;\s*$/, '').trim();

// SQL de crescimento diário por tablespace via AWR (dba_hist_*)
const SQL_CRESCIMENTO = fs.readFileSync(path.join(__dirname, '../config/op_crescimento.sql'), 'utf8')
  .replace(/;\s*$/, '').trim();

// dias de retenção configurados no AWR (usado no título dinâmico da seção de crescimento)
const SQL_RETENCAO =
  "SELECT EXTRACT(DAY FROM retention) AS dias FROM dba_hist_wr_control " +
  "WHERE dbid = (SELECT dbid FROM v$database) AND ROWNUM = 1";

const TIMEOUT_MS = 12000;

// ── auditoria ─────────────────────────────────────────────────
// grava em TB_OPERACAO_LOG — tolera ausência da tabela (não quebra a operação)
async function auditar(login, codInstancia, operacao, parametros, resultado, mensagem) {
  try {
    const pk = await db.execute('SELECT SEQ_OPERACAO_LOG.NEXTVAL AS ID FROM DUAL');
    await db.execute(
      `INSERT INTO TB_OPERACAO_LOG
         (COD_LOG, LOGIN_USUARIO, COD_INSTANCIA, OPERACAO, PARAMETROS, RESULTADO, MENSAGEM, DATA_EXECUCAO)
       VALUES (:1,:2,:3,:4,:5,:6,:7, SYSDATE)`,
      [ pk.rows[0].ID, login || null, codInstancia || null, operacao,
        (parametros || '').slice(0, 500), resultado, (mensagem || '').slice(0, 2000) ]
    );
  } catch (e) {
    logger.warn('operacao.auditar', 'Falha ao gravar TB_OPERACAO_LOG — ' + e.message);
  }
}

// ── helpers de conexão ────────────────────────────────────────
function buildConnStr(inst) {
  const host  = inst.ALIAS_DNS || inst.IP || inst.NOME_SERVIDOR;
  const porta = inst.PORTA_LISTENER || 1521;
  const sid   = inst.NOME_INSTANCIA;
  return '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=' + host + ')(PORT=' + porta + '))(CONNECT_DATA=(SID=' + sid + ')))';
}

async function resolverInstancia(codInstancia) {
  const r = await db.execute(
    `SELECT i.cod_instancia, i.nome_instancia,
            b.cod_banco, b.nome_banco, b.alias_dns, b.porta_listener, b.oracle_home,
            s.cod_servidor, s.nome_servidor, s.ip,
            sn.senha_encriptada
     FROM tb_banco b
     JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco
     JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor
     LEFT JOIN tb_senha sn ON sn.cod_senha = b.fk_cod_senha
     WHERE i.cod_instancia = :1 AND i.data_desativacao IS NULL`,
    [codInstancia]
  );
  return r.rows[0] || null;
}

// resolve a senha cadastrada no módulo de Acessos (tb_acesso) para este banco+usuário.
// Um Acesso é "de banco OU de servidor" (nunca ambos), então a credencial de banco
// tem fk_cod_servidor NULL — casamos por banco+usuário, ignorando o servidor.
async function resolverSenhaAcesso(codBanco, usuario) {
  if (!codBanco || !usuario) return null;
  const r = await db.execute(
    `SELECT sn.senha_encriptada AS senha
     FROM tb_acesso a
     JOIN tb_usuario u  ON u.cod_usuario = a.fk_cod_usuario
     JOIN tb_senha   sn ON sn.cod_senha  = a.fk_cod_senha
     WHERE a.fk_cod_banco = :1
       AND UPPER(u.nome_usuario) = UPPER(:2)
       AND a.data_desativacao IS NULL AND sn.data_desativacao IS NULL
       AND ROWNUM = 1`,
    [codBanco, usuario]
  );
  return r.rows.length ? r.rows[0].SENHA : null;
}

function mapOraErro(msg) {
  msg = msg || '';
  if (msg === 'TIMEOUT')             return 'Timeout de conexão com a instância';
  if (msg.indexOf('ORA-01017') >= 0) return 'Credencial inválida (ORA-01017)';
  if (msg.indexOf('ORA-12541') >= 0) return 'Sem listener no servidor (ORA-12541)';
  if (msg.indexOf('ORA-12514') >= 0) return 'Serviço/SID não registrado (ORA-12514)';
  if (msg.indexOf('ORA-12170') >= 0) return 'Timeout de rede (ORA-12170)';
  return msg;
}

// conecta na instância; lança erro com .status quando aplicável
async function conectar(codInstancia, usuario, senhaFallback) {
  const inst = await resolverInstancia(codInstancia);
  if (!inst) throw erro('Instância não encontrada', 404);
  // prioridade da senha (alinha com o rótulo da tela "usa a cadastrada se vazio"):
  // 1) a DIGITADA no campo (se preenchida) 2) Acesso cadastrado (banco+usuário) 3) senha do banco
  const senhaAcesso = await resolverSenhaAcesso(inst.COD_BANCO, usuario);
  const senha = senhaFallback || senhaAcesso || inst.SENHA_ENCRIPTADA;
  if (!senha) throw erro('Sem senha para o usuário "' + usuario + '" — cadastre um Acesso (banco+servidor+usuário) ou a Senha SYS/SYSTEM do banco, ou informe uma senha de fallback.', 400);
  const opts = { user: usuario, password: senha, connectString: buildConnStr(inst) };
  // SYS só conecta como SYSDBA (ORA-28009: connection as SYS should be as SYSDBA or SYSOPER)
  if (String(usuario).trim().toUpperCase() === 'SYS') opts.privilege = oracledb.SYSDBA;
  // debug: mostra host/porta/SID reais e a ORIGEM da senha (nunca a senha em si)
  const origemSenha = senhaFallback ? 'digitada' : (senhaAcesso ? 'acesso' : (inst.SENHA_ENCRIPTADA ? 'banco' : 'nenhuma'));
  logger.info('operacao.conectar', 'user=' + usuario + ' sysdba=' + (opts.privilege ? 'sim' : 'nao') +
    ' senha=' + origemSenha + ' len=' + (senha ? String(senha).length : 0) + ' conn=' + opts.connectString);
  const conn = await Promise.race([
    oracledb.getConnection(opts),
    new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), TIMEOUT_MS))
  ]);
  return { conn, inst };
}

// ── validações (defesa contra injeção em DDL) ─────────────────
function erro(msg, status) { const e = new Error(msg); e.status = status || 500; return e; }
function intPos(v) { const n = Number(v); return (Number.isInteger(n) && n > 0) ? n : null; }
function validaIdent(s) { return /^[A-Za-z0-9_$#]+$/.test(s || ''); }

// resolve o nome REAL do datafile pelo file_id (nunca confia na string do cliente)
async function resolverDatafile(conn, fileId) {
  const r = await conn.execute('SELECT file_name FROM dba_data_files WHERE file_id = :1', [fileId]);
  if (!r.rows.length) throw erro('Datafile não encontrado (file_id ' + fileId + ')', 400);
  const fname = r.rows[0].FILE_NAME;
  if (fname.indexOf("'") >= 0) throw erro('Nome de datafile inválido', 400);
  return fname;
}

// deriva o caminho do novo datafile a partir de um datafile existente da tablespace
function derivarNovoDatafile(modelo, tbs) {
  if (modelo.charAt(0) === '+') {
    // ASM: usar o diskgroup (parte antes da primeira '/') — Oracle gera nome OMF
    return modelo.split('/')[0];
  }
  const sep = modelo.lastIndexOf('/') >= 0 ? '/' : '\\';
  const dir = modelo.substring(0, modelo.lastIndexOf(sep));
  return dir + sep + tbs.toLowerCase() + '_' + Date.now() + '.dbf';
}

// ── POST /espaco/:codInstancia ────────────────────────────────
router.post('/espaco/:codInstancia', async function (req, res) {
  const codInstancia  = Number(req.params.codInstancia);
  const usuario       = (req.body.usuario || 'SYSTEM').trim();
  const senhaFallback = (req.body.senha || '').trim() || null;
  const login         = (req.user && req.user.login) || null;

  let conn, inst;
  try {
    ({ conn, inst } = await conectar(codInstancia, usuario, senhaFallback));
    const r = await conn.execute(SQL_ESPACO);

    // Crescimento via AWR — RESILIENTE: se o AWR/Diagnostics Pack/privilégio faltar
    // (ou não houver snapshots suficientes), a avaliação de espaço não pode quebrar.
    // callTimeout limita a consulta AWR (pode ser pesada) sem travar a resposta.
    let crescimento = [], retencaoDias = null, crescimentoErro = null;
    try {
      conn.callTimeout = TIMEOUT_MS;
      const rc = await conn.execute(SQL_CRESCIMENTO);
      crescimento = rc.rows;
      const rr = await conn.execute(SQL_RETENCAO);
      retencaoDias = rr.rows.length ? rr.rows[0].DIAS : null;
    } catch (eAwr) {
      crescimentoErro = mapOraErro(eAwr.message);
      logger.warn('operacao.espaco', 'Crescimento AWR indisponível — ' + eAwr.message);
    } finally {
      try { conn.callTimeout = 0; } catch (e3) {}
    }

    await auditar(login, codInstancia, 'ESPACO', 'user=' + usuario + ' banco=' + inst.NOME_BANCO, 'OK', r.rows.length + ' tablespace(s)');
    res.json({
      instancia: inst.NOME_INSTANCIA, banco: inst.NOME_BANCO, tablespaces: r.rows,
      crescimento: crescimento, retencao_dias: retencaoDias, crescimento_erro: crescimentoErro
    });
  } catch (e) {
    const motivo = mapOraErro(e.message);
    await auditar(login, codInstancia, 'ESPACO', 'user=' + usuario, 'ERRO', motivo);
    res.status(e.status || 500).json({ error: motivo });
  } finally {
    if (conn) { try { await conn.close(); } catch (e2) {} }
  }
});

// ── POST /datafiles/:codInstancia   body { usuario, senha, tablespace } ──
router.post('/datafiles/:codInstancia', async function (req, res) {
  const codInstancia  = Number(req.params.codInstancia);
  const usuario       = (req.body.usuario || 'SYSTEM').trim();
  const senhaFallback = (req.body.senha || '').trim() || null;
  const tablespace    = (req.body.tablespace || '').trim();
  if (!tablespace) return res.status(400).json({ error: 'Tablespace não informada' });

  let conn;
  try {
    ({ conn } = await conectar(codInstancia, usuario, senhaFallback));
    const r = await conn.execute(
      `SELECT file_id, file_name,
              ROUND(bytes/1024/1024, 1)    AS mb,
              autoextensible,
              ROUND(maxbytes/1024/1024, 1) AS max_mb
       FROM dba_data_files WHERE tablespace_name = :1 ORDER BY file_id`,
      [tablespace]
    );
    res.json({ tablespace: tablespace, datafiles: r.rows });
  } catch (e) {
    res.status(e.status || 500).json({ error: mapOraErro(e.message) });
  } finally {
    if (conn) { try { await conn.close(); } catch (e2) {} }
  }
});

// ── POST /tablespace/:codInstancia — RESIZE | AUTOEXTEND | ADD_DATAFILE ──
router.post('/tablespace/:codInstancia', async function (req, res) {
  const codInstancia  = Number(req.params.codInstancia);
  const usuario       = (req.body.usuario || 'SYSTEM').trim();
  const senhaFallback = (req.body.senha || '').trim() || null;
  const login         = (req.user && req.user.login) || null;
  const acao          = (req.body.acao || '').trim().toUpperCase();

  let conn, inst;
  try {
    ({ conn, inst } = await conectar(codInstancia, usuario, senhaFallback));

    let ddl, operacao, parametros;

    if (acao === 'RESIZE') {
      const fileId = intPos(req.body.file_id);
      const novoMb = intPos(req.body.tamanho_mb);
      if (!fileId || !novoMb) throw erro('file_id e tamanho_mb (inteiros > 0) são obrigatórios', 400);
      const fname = await resolverDatafile(conn, fileId);
      ddl = "ALTER DATABASE DATAFILE '" + fname + "' RESIZE " + novoMb + "M";
      operacao = 'RESIZE_DATAFILE';
      parametros = 'file=' + fname + ' novo=' + novoMb + 'M';

    } else if (acao === 'AUTOEXTEND') {
      const fileId = intPos(req.body.file_id);
      if (!fileId) throw erro('file_id (inteiro > 0) é obrigatório', 400);
      const fname = await resolverDatafile(conn, fileId);
      if (req.body.autoextend) {
        const nextMb = intPos(req.body.next_mb);
        if (!nextMb) throw erro('next_mb (inteiro > 0) é obrigatório para ligar autoextend', 400);
        const maxMb = intPos(req.body.maxsize_mb); // opcional — null = UNLIMITED
        ddl = "ALTER DATABASE DATAFILE '" + fname + "' AUTOEXTEND ON NEXT " + nextMb + "M MAXSIZE " + (maxMb ? maxMb + "M" : "UNLIMITED");
        parametros = 'file=' + fname + ' ON next=' + nextMb + 'M max=' + (maxMb ? maxMb + 'M' : 'UNLIMITED');
      } else {
        ddl = "ALTER DATABASE DATAFILE '" + fname + "' AUTOEXTEND OFF";
        parametros = 'file=' + fname + ' OFF';
      }
      operacao = 'AUTOEXTEND';

    } else if (acao === 'ADD_DATAFILE') {
      const tbs = (req.body.tablespace || '').trim();
      if (!validaIdent(tbs)) throw erro('Tablespace inválida', 400);
      const tamMb = intPos(req.body.tamanho_mb);
      if (!tamMb) throw erro('tamanho_mb (inteiro > 0) é obrigatório', 400);
      // valida existência e deriva localização de um datafile existente
      const rtbs = await conn.execute(
        'SELECT file_name FROM dba_data_files WHERE tablespace_name = :1 AND ROWNUM = 1', [tbs]);
      if (!rtbs.rows.length) throw erro('Tablespace não encontrada ou sem datafiles: ' + tbs, 400);
      const novoPath = derivarNovoDatafile(rtbs.rows[0].FILE_NAME, tbs);
      let ae = '';
      if (req.body.autoextend) {
        const nextMb = intPos(req.body.next_mb);
        if (!nextMb) throw erro('next_mb (inteiro > 0) é obrigatório com autoextend', 400);
        const maxMb = intPos(req.body.maxsize_mb);
        ae = " AUTOEXTEND ON NEXT " + nextMb + "M MAXSIZE " + (maxMb ? maxMb + "M" : "UNLIMITED");
      }
      ddl = "ALTER TABLESPACE " + tbs + " ADD DATAFILE '" + novoPath + "' SIZE " + tamMb + "M" + ae;
      operacao = 'ADD_DATAFILE';
      parametros = 'tbs=' + tbs + ' size=' + tamMb + 'M path=' + novoPath;

    } else {
      throw erro('Ação inválida: ' + acao, 400);
    }

    await conn.execute(ddl);   // DDL é auto-commit
    await auditar(login, codInstancia, operacao, parametros, 'OK', ddl);
    res.json({ ok: true, ddl: ddl });

  } catch (e) {
    const motivo = mapOraErro(e.message);
    await auditar(login, codInstancia, 'TABLESPACE:' + (acao || '?'), 'user=' + usuario, 'ERRO', motivo);
    res.status(e.status || 500).json({ error: motivo });
  } finally {
    if (conn) { try { await conn.close(); } catch (e2) {} }
  }
});

// ── Canal B: start/stop via SSH + sqlplus / as sysdba ─────────
// STARTUP/SHUTDOWN não funcionam por conexão SQL remota (o serviço não fica
// registrado no listener com o banco down), por isso rodamos no PRÓPRIO servidor
// via SSH (OS auth: usuário 'oracle' no grupo dba → 'sqlplus / as sysdba').
const POWER_TIMEOUT_MS = 180000;  // startup/shutdown podem levar minutos

// valida o caminho do ORACLE_HOME antes de injetar no script (defesa em profundidade:
// já vai entre aspas simples no .sh, então basta garantir que não contém aspas/controle).
function validaHome(s) { return typeof s === 'string' && s.length > 0 && !/['"\r\n\0]/.test(s); }

// conecta por SSH, sobe um script via SFTP e o executa com o wrapper csh-safe.
// Resolve com o stdout do script. Genérico (usado por /power e /fs). Mesmo padrão
// (e salvaguardas de shell de login CSH em Solaris/AIX) de descoberta.js e ssh.js.
function sshRunScript(host, sshUser, sshSenha, scriptConteudo) {
  return new Promise(function (resolve, reject) {
    const conn = new Client();
    let privateKey;
    try { privateKey = fs.readFileSync('/home/oracle/.ssh/id_ed25519'); } catch (e) {}

    const scriptRemoto = '/tmp/dbo_ssh_' + Date.now() + '.sh';
    // NÃO carregar /etc/profile nem $HOME/.profile aqui: os scripts do Canal B montam
    // o próprio ambiente (op_power.sh resolve ORACLE_HOME pelo oratab e exporta SID/HOME/
    // PATH/LD_LIBRARY_PATH antes do sqlplus; op_fs.sh só usa df/uname/oratab). Carregar o
    // profile era ATIVAMENTE NOCIVO: em servidores cujo $HOME/.profile é ksh (ex.:
    // brptlmdb03), um erro de sintaxe/exit ao carregá-lo sob sh abortava a cadeia inteira
    // ANTES do 'exec' → script nunca rodava e o stdout voltava vazio. Mesma correção já
    // aplicada em ssh.js e descoberta.js (ver [[gotcha-shell-login-csh]]).
    const inner =
      'PATH=/usr/xpg4/bin:/usr/bin:/bin:/usr/ccs/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH; export PATH; ' +
      'if [ -x /usr/bin/bash ]; then B=/usr/bin/bash; ' +
      'elif [ -x /bin/bash ]; then B=/bin/bash; ' +
      'elif [ -x /usr/bin/ksh ]; then B=/usr/bin/ksh; ' +
      'elif [ -x /bin/ksh ]; then B=/bin/ksh; ' +
      'else B=/bin/sh; fi; ' +
      'exec "$B" ' + scriptRemoto;
    const cmd = "/bin/sh -c '" + inner + "'";

    let done = false;
    const finish = function (err, out) {
      if (done) return; done = true;
      try { conn.end(); } catch (e) {}
      err ? reject(err) : resolve(out);
    };
    const timer = setTimeout(function () { finish(new Error('TIMEOUT')); }, POWER_TIMEOUT_MS);

    conn.on('ready', function () {
      conn.sftp(function (err, sftp) {
        if (err) { clearTimeout(timer); return finish(new Error('SFTP: ' + err.message)); }
        const stream = sftp.createWriteStream(scriptRemoto, { mode: '0700' });
        stream.write(scriptConteudo);
        stream.end();
        stream.on('error', function (e) { clearTimeout(timer); finish(new Error('Erro ao enviar script: ' + e.message)); });
        stream.on('close', function () {
          sftp.end();
          conn.exec(cmd, { pty: false }, function (err2, execStream) {
            if (err2) { clearTimeout(timer); return finish(err2); }
            let out = '';
            execStream.on('data', function (d) { out += d; });
            execStream.stderr.on('data', function () {});   // ignora stderr
            execStream.on('close', function () { clearTimeout(timer); finish(null, out); });
          });
        });
      });
    }).on('error', function (err) { clearTimeout(timer); finish(err); })
      .connect({
        host: host, port: 22, username: sshUser, readyTimeout: 15000,
        ...(privateKey ? { privateKey } : {}),
        ...(sshSenha   ? { password: sshSenha } : {}),
        algorithms: {
          kex: ['curve25519-sha256','curve25519-sha256@libssh.org',
                'diffie-hellman-group14-sha256','diffie-hellman-group16-sha512',
                'diffie-hellman-group-exchange-sha256','ecdh-sha2-nistp256',
                'diffie-hellman-group1-sha1','diffie-hellman-group14-sha1',
                'diffie-hellman-group-exchange-sha1'],
          // amplo (default OpenSSH); ed25519 necessário p/ Solaris 11.4 (ssh2 1.17 suporta)
          serverHostKey: ['ssh-ed25519','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521','rsa-sha2-512','rsa-sha2-256','ssh-rsa'],
          cipher: ['aes128-ctr','aes192-ctr','aes256-ctr','aes128-gcm','aes256-gcm','aes128-cbc','aes256-cbc']
        }
      });
  });
}

// extrai a linha JSON emitida pelo op_power.sh (ignora banners de profile antes do '{')
function parsearPower(out) {
  const start = out.indexOf('{');
  const end   = out.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(out.slice(start, end + 1)); } catch (e) { return null; }
}

// ── POST /power/:codInstancia  body { acao:'STATUS'|'START'|'STOP', ssh_user, ssh_senha, confirmacao } ──
// STATUS apenas avalia o estado da instância (ativa/inativa) — é o que a UI chama
// no botão "Avaliar" antes de oferecer o botão de ação cabível.
router.post('/power/:codInstancia', async function (req, res) {
  const codInstancia = Number(req.params.codInstancia);
  const acao         = (req.body.acao || '').trim().toUpperCase();
  const sshUser      = (req.body.ssh_user || 'oracle').trim() || 'oracle';
  const sshSenha     = (req.body.ssh_senha || '').trim() || null;
  const login        = (req.user && req.user.login) || null;

  if (acao !== 'STATUS' && acao !== 'START' && acao !== 'STOP')
    return res.status(400).json({ error: 'Ação inválida (use STATUS, START ou STOP)' });

  try {
    const inst = await resolverInstancia(codInstancia);
    if (!inst) return res.status(404).json({ error: 'Instância não encontrada' });

    // defesa em profundidade: SHUTDOWN exige confirmação pelo nome da instância
    if (acao === 'STOP') {
      const conf = String(req.body.confirmacao || '').trim().toUpperCase();
      if (conf !== String(inst.NOME_INSTANCIA || '').trim().toUpperCase())
        return res.status(400).json({ error: 'Confirmação inválida: digite o nome da instância para parar o banco.' });
    }

    const sid  = String(inst.NOME_INSTANCIA || '');
    const home = String(inst.ORACLE_HOME || '');
    if (!validaIdent(sid))  return res.status(400).json({ error: 'ORACLE_SID inválido na instância' });
    // ORACLE_HOME é OPCIONAL: se vazio, o op_power.sh resolve pelo oratab do servidor
    // (por SID). Só barra se vier preenchido e com caractere perigoso (aspas/controle).
    if (home && !validaHome(home)) return res.status(400).json({ error: 'ORACLE_HOME inválido no banco (contém caractere não permitido)' });

    const host = inst.IP || inst.NOME_SERVIDOR;
    if (!host) return res.status(400).json({ error: 'Servidor sem IP/nome para SSH' });

    // monta o script substituindo os placeholders pelos valores VALIDADOS
    // substituição com FUNÇÃO (não string) — evita que um '$' no valor (SID pode ter '$')
    // seja interpretado como referência de captura ($1, $&, …) pelo String.replace.
    const template = fs.readFileSync(OP_POWER_SCRIPT, 'utf8');
    const script = template
      .replace('__ACAO__', function () { return acao; })
      .replace('__ORACLE_SID__', function () { return sid; })
      .replace('__ORACLE_HOME__', function () { return home; });

    logger.info('operacao.power', 'acao=' + acao + ' inst=' + sid + ' host=' + host + ' ssh_user=' + sshUser + ' login=' + (login || '—'));

    let out;
    try {
      out = await sshRunScript(host, sshUser, sshSenha, script);
    } catch (e) {
      const motivo = e.message === 'TIMEOUT' ? 'Timeout na operação SSH (excedeu ' + (POWER_TIMEOUT_MS / 1000) + 's)' : ('SSH: ' + e.message);
      await auditar(login, codInstancia, 'POWER:' + acao, 'host=' + host + ' ssh_user=' + sshUser, 'ERRO', motivo);
      return res.status(500).json({ error: motivo });
    }

    const data = parsearPower(out);
    if (!data) {
      await auditar(login, codInstancia, 'POWER:' + acao, 'host=' + host, 'ERRO', 'saída não parseável');
      return res.status(500).json({ error: 'Saída inesperada do servidor', raw: out });
    }

    const ok    = Number(data.ok) === 1;
    const ativo = Number(data.ativo) === 1;

    // STATUS é read-only (avaliação): não audita para não poluir o log a cada clique.
    if (acao !== 'STATUS') {
      const resumo = 'status=' + (data.status || '—') + (data.erro ? (' erro=' + data.erro) : '');
      await auditar(login, codInstancia, 'POWER:' + acao, 'host=' + host + ' ssh_user=' + sshUser, ok ? 'OK' : 'ERRO', resumo);
    }

    if (!ok) {
      const acaoTxt = acao === 'START' ? 'Falha ao iniciar' : (acao === 'STOP' ? 'Falha ao parar' : 'Falha ao avaliar');
      return res.status(500).json({
        error: data.erro === 'sqlplus_inacessivel'
          ? 'sqlplus inacessível no ORACLE_HOME informado'
          : (acaoTxt + ' — status atual: ' + (data.status || 'desconhecido')),
        ativo: ativo, status: data.status || '', saida: data.saida || ''
      });
    }
    res.json({ ok: true, acao: acao, ativo: ativo, status: data.status || '', saida: data.saida || '' });

  } catch (e) {
    await auditar(login, codInstancia, 'POWER:' + acao, 'user_ssh=' + sshUser, 'ERRO', e.message);
    res.status(e.status || 500).json({ error: mapOraErro(e.message) });
  }
});

// ── POST /fs/:codInstancia  body { ssh_user, ssh_senha } ──────
// Continuidade: ocupação dos file systems dos softwares Oracle (DB + Grid) no
// servidor da instância. Read-only (não audita). Agrupa por mount em JS.
router.post('/fs/:codInstancia', async function (req, res) {
  const codInstancia = Number(req.params.codInstancia);
  const sshUser  = (req.body.ssh_user || 'oracle').trim() || 'oracle';
  const sshSenha = (req.body.ssh_senha || '').trim() || null;

  try {
    const inst = await resolverInstancia(codInstancia);
    if (!inst) return res.status(404).json({ error: 'Instância não encontrada' });
    const host = inst.IP || inst.NOME_SERVIDOR;
    if (!host) return res.status(400).json({ error: 'Servidor sem IP/nome para SSH' });

    const script = fs.readFileSync(OP_FS_SCRIPT, 'utf8');
    let out;
    try {
      out = await sshRunScript(host, sshUser, sshSenha, script);
    } catch (e) {
      return res.status(500).json({ error: e.message === 'TIMEOUT' ? 'Timeout na coleta SSH' : ('SSH: ' + e.message) });
    }

    const start = out.indexOf('{'), end = out.lastIndexOf('}');
    let data = null;
    if (start >= 0 && end > start) { try { data = JSON.parse(out.slice(start, end + 1)); } catch (e) {} }
    if (!data) return res.status(500).json({ error: 'Saída inesperada do servidor', raw: out });

    // agrupa por mount (um FS pode hospedar vários homes) e agrega tipos/homes
    const porMount = {};
    (data.filesystems || []).forEach(function (f) {
      const k = f.mount || f.fs;
      if (!porMount[k]) porMount[k] = { fs: f.fs, mount: f.mount, total_kb: f.total_kb, used_kb: f.used_kb, avail_kb: f.avail_kb, pct: f.pct, tipos: {}, homes: [] };
      const m = porMount[k];
      if (f.home && m.homes.indexOf(f.home) < 0) m.homes.push(f.home);
      if (f.tipo) m.tipos[f.tipo] = 1;
    });
    const filesystems = Object.keys(porMount).map(function (k) {
      const m = porMount[k];
      m.tipo = Object.keys(m.tipos).sort().join('+');   // DB | GRID | DB+GRID
      delete m.tipos;
      return m;
    }).sort(function (a, b) { return (Number(b.pct) || 0) - (Number(a.pct) || 0); });

    res.json({ os: data.os, servidor: inst.NOME_SERVIDOR, filesystems: filesystems, erro: data.erro || null });
  } catch (e) {
    res.status(e.status || 500).json({ error: mapOraErro(e.message) });
  }
});

module.exports = router;
