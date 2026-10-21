'use strict';

const express = require('express');
const router  = express.Router();
const Client  = require('ssh2').Client;
const fs      = require('fs');
const path    = require('path');
const db      = require('../config/db');
const logger  = require('../config/logger');

const SCRIPT_LOCAL = path.join(__dirname, '../config/check_banco.sh');

// parser do formato JSON emitido por check_banco.sh
// [{"status":0,"sid":"...","motivo":"..."},{"status":1,"sid":"...",...},...]
function parsearSaida(output) {
  var bancos = [], ignorados = [];
  var data;
  try {
    // bash -l pode emitir mensagens do profile antes do JSON;
    // extrair o array pelo primeiro '[' e último ']' para ignorar esse prefixo.
    var start = output.indexOf('[');
    var end   = output.lastIndexOf(']');
    if (start === -1 || end === -1 || end < start) return { bancos: bancos, ignorados: ignorados };
    data = JSON.parse(output.slice(start, end + 1));
  } catch(e) {
    return { bancos: bancos, ignorados: ignorados };
  }
  if (!Array.isArray(data)) return { bancos: bancos, ignorados: ignorados };
  for (var i = 0; i < data.length; i++) {
    var item = data[i];
    if (item.status === 0) {
      ignorados.push({ sid: item.sid || '', motivo: item.motivo || '' });
      continue;
    }
    if (item.status === 1) {
      var cdb_raw = item.cdb || 'N';
      var cdb = (cdb_raw.toUpperCase() === 'YES' || cdb_raw.toUpperCase() === 'Y') ? 'Y' : 'N';
      bancos.push({
        sid:            item.sid            || '',
        usuario:        item.usuario        || '',
        oracle_home:    item.oracle_home    || '',
        versao:         item.versao         || '',
        nome_banco:     item.nome_banco     || '',
        db_unique_name: item.db_unique_name || '',
        dbid:           String(item.dbid == null ? '' : item.dbid).trim(),
        log_mode:       item.log_mode       || '',
        cdb:            cdb,
        characterset:   item.characterset   || '',
        storage:        item.storage        || '',
        porta_listener: item.porta_listener || '1521',
        nome_instancia: item.sid            || ''
      });
    }
  }
  return { bancos: bancos, ignorados: ignorados };
}

function criarConexao(host, usuario, senha) {
  var conn = new Client();
  var privateKey;
  try { privateKey = fs.readFileSync('/home/oracle/.ssh/id_ed25519'); } catch(e) {}
  var connOpts = {
    host: host, port: 22, username: usuario, readyTimeout: 15000,
    ...(privateKey ? { privateKey } : {}),
    ...(senha      ? { password: senha } : {}),
    algorithms: {
      kex: ['curve25519-sha256','curve25519-sha256@libssh.org',
            'diffie-hellman-group14-sha256','diffie-hellman-group16-sha512',
            'diffie-hellman-group-exchange-sha256','ecdh-sha2-nistp256',
            'diffie-hellman-group1-sha1','diffie-hellman-group14-sha1',
            'diffie-hellman-group-exchange-sha1'],
      // conjunto amplo (igual ao default do OpenSSH). ssh2 1.17 suporta ed25519 e
      // rsa-sha2-*; incluir ssh-ed25519 é essencial p/ Solaris 11.4 (ssacpdb1), que
      // só oferece ed25519/rsa e recusa o ssh-rsa SHA-1.
      serverHostKey: ['ssh-ed25519','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521','rsa-sha2-512','rsa-sha2-256','ssh-rsa'],
      cipher: ['aes128-ctr','aes192-ctr','aes256-ctr','aes128-gcm','aes256-gcm','aes128-cbc','aes256-cbc']
    }
  };
  return { conn: conn, opts: connOpts };
}

router.post('/descobrir', function(req, res) {
  var host = req.body.host, usuario = req.body.usuario, senha = req.body.senha;
  if (!host || !usuario) return res.status(400).json({ error: 'host e usuario são obrigatórios' });

  var scriptConteudo = fs.readFileSync(SCRIPT_LOCAL, 'utf8');
  // nome único para o script remoto
  var scriptRemoto = '/tmp/dbo_check_banco_' + Date.now() + '.sh';

  var par = criarConexao(host, usuario, senha);
  var conn = par.conn;

  conn.on('ready', function() {

    // passo 1: enviar script via sftp
    conn.sftp(function(err, sftp) {
      if (err) { conn.end(); return res.status(500).json({ error: 'SFTP: ' + err.message }); }

      var stream = sftp.createWriteStream(scriptRemoto, { mode: '0700' });
      stream.write(scriptConteudo);
      stream.end();
      stream.on('close', function() {
        sftp.end();

        // passo 2: executar o script remoto forçando um shell POSIX no início.
        //
        // O shell de LOGIN do usuário pode ser CSH (comum em Solaris/AIX — ex.: o
        // 'oraerp' em brsserpdb1 loga em '-csh'). O ssh2 'exec' roda o comando no
        // shell de login, e o csh NÃO entende a sintaxe sh usada aqui (if/then/fi,
        // 2>/dev/null, ||) — falharia antes do script rodar, zerando a coleta.
        //
        // Solução: encapsular tudo em '/bin/sh -c "..."'. Do ponto de vista do csh
        // isso é um comando SIMPLES (sem operadores) dentro de aspas simples, que ele
        // apenas executa sem interpretar; o /bin/sh (Bourne/ksh/posix, presente em
        // qualquer Unix) reassume e escolhe o interpretador do script.
        //
        // A detecção usa só '[ -x ]' + if/elif — portável até no Bourne sh legado do
        // Solaris (que não tem 'command -v'). bash é preferido; ksh cobre AIX/Solaris.
        // Como não usamos mais 'bash --login', fixamos um PATH robusto (inclui
        // /usr/xpg4/bin e /usr/ccs/bin do Solaris — onde ficam sed/awk POSIX).
        //
        // NÃO carregamos /etc/profile nem $HOME/.profile aqui. O check_banco.sh resolve
        // o ORACLE_HOME sozinho pelo oratab (por SID) e EXPORTA ORACLE_HOME/SID/PATH/
        // LD_LIBRARY_PATH antes do sqlplus (ver [[gotcha-sqlplus-export]]) — não depende
        // do profile. Além de inútil, carregar o profile era ATIVAMENTE NOCIVO: em
        // servidores cujo $HOME/.profile é ksh (ex.: brptlmdb03), um erro de sintaxe/exit
        // ao carregá-lo sob sh abortava a cadeia inteira ANTES do 'exec', o script nunca
        // rodava e o stdout voltava vazio -> "Script não retornou dados". Mesma correção
        // já aplicada em ssh.js (check de servidor).
        var inner =
          'PATH=/usr/xpg4/bin:/usr/bin:/bin:/usr/ccs/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH; export PATH; ' +
          'if [ -x /usr/bin/bash ]; then B=/usr/bin/bash; ' +
          'elif [ -x /bin/bash ]; then B=/bin/bash; ' +
          'elif [ -x /usr/bin/ksh ]; then B=/usr/bin/ksh; ' +
          'elif [ -x /bin/ksh ]; then B=/bin/ksh; ' +
          'else B=/bin/sh; fi; ' +
          'exec "$B" ' + scriptRemoto;
        var cmd = "/bin/sh -c '" + inner + "'";
        conn.exec(cmd, { pty: false }, function(err2, execStream) {
          if (err2) { conn.end(); return res.status(500).json({ error: 'Exec: ' + err2.message }); }

          var out = '', errOut = '';
          execStream.on('data', function(d){ out += d; });
          execStream.stderr.on('data', function(d){ errOut += d; });
          execStream.on('close', async function() {
            conn.end();

            // debug: retornar saída bruta se nada parseado
            if (!out.trim()) {
              return res.status(500).json({
                error: 'Script não retornou dados.',
                stderr: errOut,
                debug: 'Tente executar manualmente: ' + cmd
              });
            }

            var parsed = parsearSaida(out);
            var bancos = parsed.bancos;
            var ignorados = parsed.ignorados;

            // verificar quais já existem por dbid, e se já têm instância neste servidor
            // CADASTRADO = banco em tb_banco com instância neste servidor
            // EXISTENTE  = banco em tb_banco sem instância neste servidor
            // NOVO       = banco não cadastrado
            // Busca TODOS os bancos ativos com o status relativo a este servidor e casa em JS
            // por DBID (normalizado para SÓ DÍGITOS, à prova de espaços/caracteres invisíveis
            // da saída do sqlplus). O +ASM (sem DBID) é tratado à parte, por nome, mais abaixo.
            // helper: extrai do row do banco os campos comparaveis (para o diff/UPDATE
            // do botao "Atualizar" no frontend). So os campos que a descoberta coleta.
            function montarCadastro(row) {
              return {
                nome_banco:      row.NOME_BANCO,
                db_unique_name:  row.DB_UNIQUE_NAME,
                dbid:            row.DBID,
                log_mode:        row.LOG_MODE,
                cdb:             row.CDB,
                characterset:    row.CHARACTERSET,
                oracle_home:     row.ORACLE_HOME,
                storage:         row.STORAGE,
                porta_listener:  row.PORTA_LISTENER,
                fk_cod_software: row.FK_COD_SOFTWARE,
                software_nome:   row.SOFTWARE_NOME
              };
            }

            var porDbid = {};        // digitosDbid -> { status, cod_banco, cadastro }
            var cadastroPorCod = {}; // cod_banco -> cadastro (p/ fallback legado por instância)
            try {
              var rEx = await db.execute(
                'SELECT b.cod_banco, b.dbid, b.nome_banco, b.db_unique_name, b.log_mode,' +
                ' b.cdb, b.characterset, b.oracle_home, b.storage, b.porta_listener,' +
                ' b.fk_cod_software, sw.nome_software AS software_nome,' +
                ' CASE WHEN EXISTS (' +
                '   SELECT 1 FROM tb_instancia i' +
                '   JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor' +
                '   WHERE i.fk_cod_banco = b.cod_banco' +
                '   AND UPPER(s.nome_servidor) = UPPER(:1)' +
                '   AND i.data_desativacao IS NULL AND s.data_desativacao IS NULL' +
                " ) THEN 'CADASTRADO' ELSE 'EXISTENTE' END AS status" +
                ' FROM tb_banco b' +
                ' LEFT JOIN tb_software sw ON sw.cod_software = b.fk_cod_software' +
                ' WHERE b.data_desativacao IS NULL',
                [host]
              );
              rEx.rows.forEach(function(row) {
                var d = String(row.DBID == null ? '' : row.DBID).replace(/\D/g, '');           // só dígitos
                if (d) porDbid[d] = { status: row.STATUS, cod_banco: row.COD_BANCO, cadastro: montarCadastro(row) };
                // indexa tambem por cod_banco p/ o fallback legado reaproveitar o cadastro
                cadastroPorCod[row.COD_BANCO] = montarCadastro(row);
              });
            } catch(e) { logger.warn('descoberta', 'Falha na classificação por DBID — ' + e.message); }

            // Fallback para bancos LEGADOS (cadastrados sem DBID ou com DBID divergente):
            // casar pela INSTÂNCIA já cadastrada NESTE servidor. É seguro contra colisão de
            // nome entre servidores diferentes, pois o escopo é o próprio servidor descoberto —
            // 'IRIS1' em ptlmdb01 identifica exatamente um banco.
            var instNesteServidor = {};   // UPPER(nome_instancia) -> cod_banco
            try {
              var rInst = await db.execute(
                'SELECT UPPER(i.nome_instancia) AS nome, i.fk_cod_banco AS cod_banco' +
                ' FROM tb_instancia i' +
                ' JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor' +
                ' WHERE UPPER(s.nome_servidor) = UPPER(:1)' +
                ' AND i.data_desativacao IS NULL AND s.data_desativacao IS NULL',
                [host]
              );
              rInst.rows.forEach(function(row) {
                if (row.NOME) instNesteServidor[row.NOME] = row.COD_BANCO;
              });
            } catch(e) { logger.warn('descoberta', 'Falha na classificação por instância — ' + e.message); }

            // ASM é por servidor (não tem DBID): só pode haver uma instância +ASM% por servidor.
            // Se este servidor já tem uma instância +ASM% cadastrada, o ASM descoberto é CADASTRADO.
            var asmNesteServidor = false;
            try {
              var rAsm = await db.execute(
                'SELECT COUNT(*) AS n FROM tb_instancia i' +
                ' JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor' +
                " WHERE UPPER(i.nome_instancia) LIKE '+ASM%'" +
                ' AND UPPER(s.nome_servidor) = UPPER(:1)' +
                ' AND i.data_desativacao IS NULL AND s.data_desativacao IS NULL',
                [host]
              );
              asmNesteServidor = (rAsm.rows[0].N || 0) > 0;
            } catch(e) { logger.warn('descoberta', 'Falha na verificação de ASM — ' + e.message); }

            var resultado = bancos.map(function(b) {
              // instância ASM: classificada por presença de +ASM% neste servidor, ignorando DBID
              var ehAsm = /^\+ASM/i.test(String(b.nome_instancia || b.nome_banco || '').trim());
              if (ehAsm) {
                return Object.assign({}, b, { status: asmNesteServidor ? 'CADASTRADO' : 'NOVO' });
              }
              // 1) casa por DBID (identidade global confiável)
              // 'cadastro' (valores atuais no inventário p/ o diff do botão "Atualizar")
              // só acompanha bancos CADASTRADO — EXISTENTE/NOVO não recebem o botão.
              var d = String(b.dbid == null ? '' : b.dbid).replace(/\D/g, '');
              if (d && porDbid[d]) {
                var m = porDbid[d];
                var extra = { status: m.status, cod_banco: m.cod_banco };
                if (m.status === 'CADASTRADO') extra.cadastro = m.cadastro;
                return Object.assign({}, b, extra);
              }
              // 2) fallback: instância já cadastrada NESTE servidor (banco legado sem DBID)
              var nomeInst = String(b.nome_instancia || '').toUpperCase();
              if (nomeInst && instNesteServidor[nomeInst]) {
                var cod = instNesteServidor[nomeInst];
                return Object.assign({}, b, { status: 'CADASTRADO', cod_banco: cod, cadastro: cadastroPorCod[cod] });
              }
              // 3) não encontrado por nenhum critério confiável → novo
              return Object.assign({}, b, { status: 'NOVO' });
            });

            // detectar versoes nao cadastradas em tb_software
            var versoes_novas = [];
            var versoes_unicas = Array.from(new Set(bancos.map(function(b){ return b.versao; }).filter(Boolean)));
            if (versoes_unicas.length) {
              try {
                var rSw = await db.execute(
                  "SELECT UPPER(TRIM(nome_software)) AS nome FROM tb_software WHERE tipo_software = 'BANCO DE DADOS' AND data_desativacao IS NULL"
                );
                var cadastradas = rSw.rows.map(function(row){ return row.NOME; });
                versoes_novas = versoes_unicas.filter(function(v){
                  return !cadastradas.includes(v.trim().toUpperCase());
                });
              } catch(e) {}
            }

            res.json({ bancos: resultado, ignorados: ignorados, raw: out, versoes_novas: versoes_novas });
          });
        });
      });

      stream.on('error', function(e) {
        conn.end();
        res.status(500).json({ error: 'Erro ao enviar script: ' + e.message });
      });
    });

  }).on('error', function(err){ res.status(500).json({ error: err.message }); })
    .connect(par.opts);
});

router.post('/confirmar', async function(req, res) {
  var cod_servidor = req.body.cod_servidor;
  var bancos = req.body.bancos;
  if (!bancos || !bancos.length) return res.status(400).json({ error: 'Nenhum banco selecionado' });

  var nomeServidor = null;
  if (cod_servidor) {
    try {
      var rSrv = await db.execute('SELECT nome_servidor FROM tb_servidor WHERE cod_servidor = :1', [Number(cod_servidor)]);
      if (rSrv.rows.length) nomeServidor = rSrv.rows[0].NOME_SERVIDOR;
    } catch(e) {}
  }

  var erros = [], inseridos = [];
  for (var i = 0; i < bancos.length; i++) {
    var b = bancos[i];
    try {
      // banco já cadastrado (neste ou em outro servidor): inserir apenas a instância
      if (b.status === 'CADASTRADO' || b.status === 'EXISTENTE') {
        if (!b.nome_instancia || !cod_servidor) {
          erros.push({ banco: b.nome_banco, erro: 'Servidor não informado para inserir instância' });
          continue;
        }
        // resolver cod_banco: preferir o já resolvido na classificação (carregado do
        // frontend); só cai para o lookup por DBID se não veio — assim bancos legados
        // (sem DBID) casados pela instância neste servidor não falham mais aqui.
        var codBancoExist = null;
        if (b.cod_banco != null && /^\d+$/.test(String(b.cod_banco))) {
          codBancoExist = Number(b.cod_banco);
        } else if (b.dbid) {
          var rBco = await db.execute(
            'SELECT cod_banco FROM tb_banco WHERE dbid = :1 AND data_desativacao IS NULL AND ROWNUM = 1', [Number(b.dbid)]
          );
          if (rBco.rows.length) codBancoExist = rBco.rows[0].COD_BANCO;
        }
        if (codBancoExist == null) {
          erros.push({ banco: b.nome_banco, erro: 'Banco não encontrado (sem DBID nem cod_banco resolvido)' });
          continue;
        }
        var rInstExist = await db.execute(
          'SELECT cod_instancia FROM tb_instancia WHERE nome_instancia = :1 AND fk_cod_servidor = :2 AND data_desativacao IS NULL AND ROWNUM = 1',
          [b.nome_instancia, Number(cod_servidor)]
        );
        if (rInstExist.rows.length) {
          erros.push({ banco: b.nome_banco, erro: `Instância '${b.nome_instancia}' já cadastrada neste servidor` });
          continue;
        }
        var pkIe = await db.execute('SELECT SEQ_INSTANCIA.NEXTVAL AS id FROM DUAL');
        var codInstE = pkIe.rows[0].ID;
        var scE = nomeServidor ? b.nome_instancia + '.' + nomeServidor : null;
        await db.execute(
          'INSERT INTO tb_instancia (cod_instancia,nome_instancia,fk_cod_banco,fk_cod_servidor,string_conexao,data_criacao)' +
          ' VALUES (:1,:2,:3,:4,:5,SYSDATE)',
          [codInstE, b.nome_instancia, codBancoExist, Number(cod_servidor), scE]
        );
        inseridos.push(b.nome_banco + ' (instância)');
        continue;
      }

      // resolver fk_cod_software pela versao do script se nao informado pelo frontend
      var codSoftware = b.fk_cod_software ? Number(b.fk_cod_software) : null;
      if (!codSoftware && b.versao) {
        try {
          var rSw = await db.execute(
            "SELECT cod_software FROM tb_software WHERE UPPER(TRIM(nome_software)) = UPPER(TRIM(:1)) AND tipo_software = 'BANCO DE DADOS' AND data_desativacao IS NULL AND ROWNUM = 1",
            [b.versao]
          );
          if (rSw.rows.length) codSoftware = rSw.rows[0].COD_SOFTWARE;
        } catch(e) {}
      }

      var pkB = await db.execute('SELECT SEQ_BANCO.NEXTVAL AS id FROM DUAL');
      var codBanco = pkB.rows[0].ID;
      await db.execute(
        'INSERT INTO tb_banco (cod_banco,nome_banco,db_unique_name,dbid,log_mode,cdb,' +
        'characterset,porta_listener,oracle_home,storage,ambiente,empresa,' +
        'fk_cod_software,data_criacao) ' +
        'VALUES (:1,:2,:3,:4,:5,:6,:7,:8,:9,:10,:11,:12,:13,SYSDATE)',
        [ codBanco, (b.nome_banco||'').toUpperCase()||null, (b.db_unique_name||'').toUpperCase()||null,
          b.dbid ? Number(b.dbid) : null, b.log_mode||null, b.cdb||'N',
          b.characterset||null, b.porta_listener ? Number(b.porta_listener) : null,
          b.oracle_home||null, b.storage||null,
          b.ambiente||null, b.empresa||null,
          codSoftware ]
      );
      if (b.nome_instancia && cod_servidor) {
        var pkI = await db.execute('SELECT SEQ_INSTANCIA.NEXTVAL AS id FROM DUAL');
        var codInst = pkI.rows[0].ID;
        var stringConexao = nomeServidor ? b.nome_instancia + '.' + nomeServidor : null;
        await db.execute(
          'INSERT INTO tb_instancia (cod_instancia,nome_instancia,fk_cod_banco,fk_cod_servidor,string_conexao,data_criacao)' +
          ' VALUES (:1,:2,:3,:4,:5,SYSDATE)',
          [codInst, b.nome_instancia, codBanco, Number(cod_servidor), stringConexao]
        );
      }
      inseridos.push(b.nome_banco);
    } catch(e) {
      erros.push({ banco: b.nome_banco, erro: e.message });
    }
  }
  res.json({ inseridos: inseridos, erros: erros });
});

// Atualiza os dados de um banco JÁ CADASTRADO com os valores coletados na descoberta.
// Usado pelo botão "Atualizar" da tela quando os dados descobertos divergem do inventário.
// Só toca nos campos que a descoberta coleta; nunca em empresa/ambiente/alias/senha/observação.
router.post('/atualizar', async function(req, res) {
  var cod_banco = Number(req.body.cod_banco);
  var campos    = req.body.campos || {};
  if (!cod_banco || isNaN(cod_banco)) return res.status(400).json({ error: 'cod_banco inválido' });

  // whitelist chave_lógica -> { col, tipo }. A chave da coluna NUNCA vem do cliente:
  // só entram no UPDATE as chaves presentes em 'campos' que existam aqui (anti-injeção).
  var WL = {
    nome_banco:      { col: 'NOME_BANCO',      tipo: 'upper' },
    db_unique_name:  { col: 'DB_UNIQUE_NAME',  tipo: 'upper' },
    dbid:            { col: 'DBID',            tipo: 'num'   },
    log_mode:        { col: 'LOG_MODE',        tipo: 'text'  },
    cdb:             { col: 'CDB',             tipo: 'text'  },
    characterset:    { col: 'CHARACTERSET',    tipo: 'text'  },
    oracle_home:     { col: 'ORACLE_HOME',     tipo: 'text'  },
    storage:         { col: 'STORAGE',         tipo: 'text'  },
    porta_listener:  { col: 'PORTA_LISTENER',  tipo: 'num'   },
    fk_cod_software: { col: 'FK_COD_SOFTWARE', tipo: 'num'   }
  };

  try {
    var rB = await db.execute(
      'SELECT cod_banco FROM tb_banco WHERE cod_banco = :1 AND data_desativacao IS NULL', [cod_banco]
    );
    if (!rB.rows.length) return res.status(404).json({ error: 'Banco não encontrado ou inativo' });

    var sets = [], binds = [], aplicados = [];
    Object.keys(campos).forEach(function(k) {
      if (!WL[k]) return;                       // ignora chave fora da whitelist
      var def = WL[k], v = campos[k], val;
      if (def.tipo === 'num') {
        val = (v === '' || v == null) ? null : Number(String(v).replace(/[^\d]/g, ''));
        if (val != null && isNaN(val)) val = null;
      } else if (def.tipo === 'upper') {
        val = (v == null || String(v).trim() === '') ? null : String(v).trim().toUpperCase();
      } else {
        val = (v == null || String(v).trim() === '') ? null : String(v).trim();
      }
      binds.push(val);
      sets.push(def.col + ' = :' + binds.length);
      aplicados.push(k);
    });

    if (!sets.length) return res.status(400).json({ error: 'Nenhum campo válido para atualizar' });

    binds.push(cod_banco);
    await db.execute(
      'UPDATE tb_banco SET ' + sets.join(', ') + ' WHERE cod_banco = :' + binds.length,
      binds
    );
    logger.info('descoberta', 'Banco ' + cod_banco + ' atualizado via descoberta: ' + aplicados.join(', '));
    res.json({ atualizado: true, campos: aplicados });
  } catch(e) {
    logger.warn('descoberta', 'Falha ao atualizar banco ' + cod_banco + ' — ' + e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/incluir-softwares', async function(req, res) {
  var versoes = req.body.versoes;
  if (!versoes || !versoes.length) return res.status(400).json({ error: 'Nenhuma versão informada' });

  var inseridos = [], erros = [];
  for (var i = 0; i < versoes.length; i++) {
    var nome = (versoes[i] || '').trim();
    if (!nome) continue;
    try {
      var pk = await db.execute('SELECT SEQ_SOFTWARE.NEXTVAL AS id FROM DUAL');
      var cod = pk.rows[0].ID;
      await db.execute(
        "INSERT INTO tb_software (cod_software, nome_software, tipo_software, plataforma) VALUES (:1, :2, 'BANCO DE DADOS', 'UNIX')",
        [cod, nome]
      );
      inseridos.push(nome);
    } catch(e) {
      erros.push({ nome: nome, erro: e.message });
    }
  }
  res.json({ inseridos: inseridos, erros: erros });
});

module.exports = router;
