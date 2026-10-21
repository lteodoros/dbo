'use strict';
// Coleta de espaco de um banco Oracle — roda a partir do servidor da DBO (poemdb01v),
// conecta por SSH ao servidor de destino (chave id_ed25519, MESMO caminho de
// routes/operacao.js) e executa 'sqlplus / as sysdba' la (autenticacao por SO — nao
// trafega senha Oracle). Reproduz o que o botao "Avaliar TBS" enxerga, mais a
// deteccao de ASM e a ocupacao de armazenamento (ASM diskgroup ou file systems).
//
// Coleta (nesta ordem), gravando tudo num .log:
//   1) Cabecalho: nome do banco, servidor e data da coleta.
//   2) Se usa ASM  -> "Utiliza ASM: SIM/NAO" (via v$parameter control_files; '+' = ASM).
//        - SIM: v$asm_diskgroup dos diskgroups %DATA%.
//        - NAO: 'df -k' do servidor + diretorios provaveis dos datafiles (v$datafile).
//   3) As duas consultas do "Avaliar TBS": ocupacao por tablespace (op_espaco.sql) e a
//      variacao/crescimento por tablespace via AWR (op_crescimento.sql).
//
// O .log fica em /packages/dbo/coleta/<servidor>_<banco>_<data>.log (no proprio poemdb01v,
// onde este script roda — a saida SSH e capturada e gravada localmente).
//
// Uso (senha SSH entre ASPAS SIMPLES; use '-' para conectar so pela chave):
//   node scripts/coleta_espaco.js <SERVIDOR> <SSH_USER> <BANCO/SID> [ORACLE_HOME|-] [SSH_SENHA]
//
// Exemplos:
//   node scripts/coleta_espaco.js brpsmg101v oracle tstsmg1
//   node scripts/coleta_espaco.js brpsmg101v oracle tstsmg1 - 'senhaSSH'
//   node scripts/coleta_espaco.js brpsmg101v oracle tstsmg1 /u01/app/oracle/product/19.0.0/dbhome_1
//
// Nada e gravado remotamente (o script sobe para /tmp e e removido no fim); a senha SSH,
// se usada, so existe na linha de comando desta execucao.

const fs   = require('fs');
const path = require('path');
const Client = require('ssh2').Client;

const [, , servidor, sshUser, banco, homeArg, sshSenhaArg] = process.argv;
if (!servidor || !sshUser || !banco) {
  console.error('Uso: node scripts/coleta_espaco.js <SERVIDOR> <SSH_USER> <BANCO/SID> [ORACLE_HOME|-] [SSH_SENHA]');
  process.exit(2);
}
const sid      = banco;                                    // BANCO usado como ORACLE_SID
const home     = (!homeArg || homeArg === '-') ? '' : homeArg;
const sshSenha = (!sshSenhaArg || sshSenhaArg === '-') ? null : sshSenhaArg;

// validacao leve — os valores sao injetados dentro de 'aspas simples' no script remoto,
// entao uma aspa simples quebraria a atribuicao (e nao ha motivo legitimo para ter uma).
[['SERVIDOR', servidor], ['SSH_USER', sshUser], ['BANCO', sid], ['ORACLE_HOME', home]]
  .forEach(([nome, val]) => { if (/'/.test(val)) { console.error(nome + ' nao pode conter aspa simples'); process.exit(2); } });

// ── SQL das telas: as MESMAS consultas do botao "Avaliar TBS" ──────────────────
// Lidas dos arquivos de config (fonte unica de verdade). Sem ';' final — terminamos
// cada bloco com '/' no heredoc do SQL*Plus.
const CFG = path.join(__dirname, '..', 'config');
function readSql(f) {
  return fs.readFileSync(path.join(CFG, f), 'utf8').replace(/;\s*$/, '').replace(/\s+$/, '');
}
let sqlEspaco, sqlCrescimento;
try {
  sqlEspaco      = readSql('op_espaco.sql');
  sqlCrescimento = readSql('op_crescimento.sql');
} catch (e) {
  console.error('Falha ao ler os SQL de config/ (op_espaco.sql / op_crescimento.sql): ' + e.message);
  process.exit(1);
}

// v$asm_diskgroup dos diskgroups %DATA% (consulta fornecida pelo DBA).
const sqlAsm =
`select decode(state,'DISMOUNTED',name||' (unmounted)',name) as dg,
(case type
   when 'NORMAL' then total_mb/1024/2
   when 'HIGH'   then total_mb/1024/3
   else  total_mb/1024 end)  tam,
(case type
   when 'NORMAL' then (total_mb-free_mb)/1024/2
   when 'HIGH'   then (total_mb-free_mb)/1024/3
   else  (total_mb-free_mb)/1024 end) ocupada,
(case type
   when 'NORMAL' then free_mb/1024/2
   when 'HIGH'   then free_mb/1024/3
   else  free_mb/1024 end)  livre,
   free_mb/decode(total_mb,0,1,total_mb)*100 perc,
   usable_file_mb/1024 usavel,
   REQUIRED_MIRROR_FREE_MB/1024 requerido,
   type
  from v$asm_diskgroup
  where NAME like '%DATA%'`;

// diretorios provaveis dos datafiles (caso NAO-ASM), a partir de v$datafile.
const sqlDfDir =
`SELECT DISTINCT SUBSTR(name, 1, INSTR(name, '/', -1) - 1) AS diretorio
FROM v$datafile
ORDER BY 1`;

// ── payload de coleta (POSIX sh). Cada bloco SQL vai num heredoc com delimitador
//    ENTRE ASPAS ('ENDSQL') para o shell NAO expandir '$' (v$parameter, v$datafile...).
//    __SID__/__OH__/__BANCO__/__SERVIDOR__ e os blocos SQL sao injetados abaixo. ──
const payloadLinhas = [
  "SID='__SID__'",
  "OH='__OH__'",
  "BANCO='__BANCO__'",
  "SERVIDOR='__SERVIDOR__'",
  "",
  "# resolve ORACLE_HOME pelo oratab (por SID) se nao informado — igual a Descoberta",
  'if [ -z "${OH}" ]; then',
  '  if   [ -f /etc/oratab ];            then OT=/etc/oratab;',
  '  elif [ -f /var/opt/oracle/oratab ]; then OT=/var/opt/oracle/oratab;',
  '  else OT=/etc/oratab; fi',
  '  OH=$(grep "^${SID}:" "${OT}" 2>/dev/null | head -1 | cut -d: -f2)',
  'fi',
  'DATA=$(date "+%Y-%m-%d %H:%M:%S")',
  '',
  'echo "======================================================================"',
  'echo " COLETA DE ESPACO — DBO"',
  'echo "======================================================================"',
  'echo " Banco     : ${BANCO}"',
  'echo " Servidor  : ${SERVIDOR}"',
  'echo " Instancia : ${SID}"',
  'echo " Data      : ${DATA}"',
  'echo " ORACLE_HOME: ${OH}"',
  'echo "======================================================================"',
  'echo',
  '',
  'if [ -z "${OH}" ] || [ ! -x "${OH}/bin/sqlplus" ]; then',
  '  echo "ERRO: ORACLE_HOME nao resolvido / sqlplus inacessivel para o SID [${SID}] (OH=[${OH}])."',
  '  echo "Confira a CAIXA do SID vs oratab e se o banco esta cadastrado no oratab."',
  '  exit 0',
  'fi',
  '',
  '# ambiente Oracle (nao dependemos de profile — montamos aqui, ver gotcha-sqlplus-export)',
  'ORACLE_SID=${SID};   export ORACLE_SID',
  'ORACLE_HOME=${OH};   export ORACLE_HOME',
  'PATH=${OH}/bin:${PATH};                        export PATH',
  'LD_LIBRARY_PATH=${OH}/lib:${LD_LIBRARY_PATH};  export LD_LIBRARY_PATH',
  'SQLPLUS="${OH}/bin/sqlplus"',
  '',
  '# ── 2) DETECCAO DE ASM (v$parameter control_files; 1o caractere "+" => ASM) ──',
  "CFFULL=$(\"${SQLPLUS}\" -s / AS SYSDBA <<'ENDSQL' 2>/dev/null",
  'SET PAGESIZE 0 FEEDBACK OFF HEADING OFF VERIFY OFF ECHO OFF LINESIZE 4000',
  "SELECT value FROM v$parameter WHERE name = 'control_files' AND rownum < 2;",
  'EXIT',
  'ENDSQL',
  ')',
  '# $() ja remove o \\n final; pegamos a 1a linha e seu 1o caractere (nada de tr -d "\\r":',
  '# a saida do sqlplus no Unix e LF, e o payload sobe por SFTP em LF).',
  "FIRST=$(printf \"%s\" \"${CFFULL}\" | sed -n '1p' | cut -c1)",
  'if [ "${FIRST}" = "+" ]; then USA_ASM=SIM; else USA_ASM=NAO; fi',
  'echo "control_files: ${CFFULL}"',
  'echo "Utiliza ASM: ${USA_ASM}"',
  'echo',
  '',
  'echo "======================================================================"',
  'if [ "${USA_ASM}" = "SIM" ]; then',
  '  echo " 2a. ASM DISKGROUPS (%DATA%) — valores em GB"',
  '  echo "----------------------------------------------------------------------"',
  '  "${SQLPLUS}" -s / AS SYSDBA <<\'ENDSQL\' 2>&1',
  'SET PAGESIZE 100 LINESIZE 220 FEEDBACK OFF VERIFY OFF ECHO OFF TRIMSPOOL ON NUMWIDTH 12',
  'COLUMN dg   FORMAT A34',
  'COLUMN type FORMAT A8',
  '__SQL_ASM__',
  '/',
  'EXIT',
  'ENDSQL',
  'else',
  '  echo " 2a. FILE SYSTEMS DO SERVIDOR (df -k)"',
  '  echo "----------------------------------------------------------------------"',
  '  df -k 2>&1',
  '  echo',
  '  echo " 2b. DIRETORIOS PROVAVEIS DOS DATAFILES (v\\$datafile)"',
  '  echo "----------------------------------------------------------------------"',
  '  "${SQLPLUS}" -s / AS SYSDBA <<\'ENDSQL\' 2>&1',
  'SET PAGESIZE 200 LINESIZE 200 FEEDBACK OFF VERIFY OFF ECHO OFF TRIMSPOOL ON',
  'COLUMN diretorio FORMAT A120',
  '__SQL_DFDIR__',
  '/',
  'EXIT',
  'ENDSQL',
  'fi',
  'echo',
  '',
  'echo "======================================================================"',
  'echo " 3. TABLESPACES — OCUPACAO (Avaliar TBS) — valores em MB"',
  'echo "----------------------------------------------------------------------"',
  '"${SQLPLUS}" -s / AS SYSDBA <<\'ENDSQL\' 2>&1',
  'SET PAGESIZE 200 LINESIZE 200 FEEDBACK OFF VERIFY OFF ECHO OFF TRIMSPOOL ON NUMWIDTH 14 SQLBLANKLINES ON',
  'COLUMN tablespace_name FORMAT A30',
  'COLUMN autoextensivel  FORMAT A6',
  '__SQL_ESPACO__',
  '/',
  'EXIT',
  'ENDSQL',
  'echo',
  '',
  'echo "======================================================================"',
  'echo " 4. TABLESPACES — VARIACAO/CRESCIMENTO via AWR (Avaliar TBS) — valores em GB"',
  'echo " (requer Diagnostics Pack; se faltar AWR/licenca, o SQL abaixo retorna erro)"',
  'echo "----------------------------------------------------------------------"',
  '"${SQLPLUS}" -s / AS SYSDBA <<\'ENDSQL\' 2>&1',
  'SET PAGESIZE 200 LINESIZE 200 FEEDBACK OFF VERIFY OFF ECHO OFF TRIMSPOOL ON NUMWIDTH 14 SQLBLANKLINES ON',
  'COLUMN tbs FORMAT A30',
  '__SQL_CRESC__',
  '/',
  'EXIT',
  'ENDSQL',
  'echo',
  'echo "===== FIM DA COLETA ====="'
];

// injeta valores e blocos (funcao no replace — evita interpretacao de $1/$& quando o
// texto contem '$', ex.: v$parameter). Cada placeholder aparece uma unica vez.
const payload = payloadLinhas.join('\n')
  .replace('__SID__',       () => sid)
  .replace('__OH__',        () => home)
  .replace('__BANCO__',     () => banco)
  .replace('__SERVIDOR__',  () => servidor)
  .replace('__SQL_ASM__',   () => sqlAsm)
  .replace('__SQL_DFDIR__', () => sqlDfDir)
  .replace('__SQL_ESPACO__',() => sqlEspaco)
  .replace('__SQL_CRESC__', () => sqlCrescimento);

// ── SSH: sobe via SFTP e executa com o wrapper csh-safe (igual routes/operacao.js) ──
// NAO carregamos /etc/profile nem $HOME/.profile no wrapper: o payload resolve o
// ORACLE_HOME pelo oratab e exporta o ambiente antes do sqlplus. Alem de desnecessario,
// carregar profile ksh sob /bin/sh pode abortar a cadeia antes do exec (ver
// memoria gotcha-shell-login-csh). O PATH explicito abaixo cobre Solaris/AIX/Linux.
let privateKey;
try { privateKey = fs.readFileSync('/home/oracle/.ssh/id_ed25519'); } catch (e) {}

const scriptRemoto = '/tmp/dbo_coleta_' + Date.now() + '.sh';
const inner =
  'PATH=/usr/xpg4/bin:/usr/bin:/bin:/usr/ccs/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH; export PATH; ' +
  'if [ -x /usr/bin/bash ]; then B=/usr/bin/bash; ' +
  'elif [ -x /bin/bash ]; then B=/bin/bash; ' +
  'elif [ -x /usr/bin/ksh ]; then B=/usr/bin/ksh; ' +
  'elif [ -x /bin/ksh ]; then B=/bin/ksh; ' +
  'else B=/bin/sh; fi; ' +
  '"$B" ' + scriptRemoto + '; rm -f ' + scriptRemoto;
const cmd = "/bin/sh -c '" + inner + "'";

// arquivo de log de saida (no proprio poemdb01v, onde este script roda)
const OUTDIR = '/packages/dbo/coleta';
const dataArq = new Date().toISOString().slice(0, 10);        // YYYY-MM-DD (sem ':' p/ nome de arquivo)
const logNome = servidor + '_' + banco + '_' + dataArq + '.log';

console.log('== Coleta de espaco ==');
console.log('servidor=' + servidor + '  ssh_user=' + sshUser + '  banco/sid=' + banco +
            '  home=' + (home || '(auto via oratab)') + '  chave=' + (privateKey ? 'sim' : 'nao') +
            '  senha_ssh=' + (sshSenha ? 'sim' : 'nao'));
console.log('log=' + path.join(OUTDIR, logNome));
console.log('------------------------------------------------------------');

let saida = '';   // acumula tudo que voltar do destino, para gravar no .log

const conn = new Client();
conn.on('ready', function () {
  conn.sftp(function (err, sftp) {
    if (err) { console.error('SFTP: ' + err.message); conn.end(); process.exit(1); }
    const stream = sftp.createWriteStream(scriptRemoto, { mode: '0700' });
    stream.write(payload);
    stream.end();
    stream.on('error', function (e) { console.error('Erro ao enviar script: ' + e.message); conn.end(); process.exit(1); });
    stream.on('close', function () {
      sftp.end();
      conn.exec(cmd, { pty: false }, function (err2, execStream) {
        if (err2) { console.error('Exec: ' + err2.message); conn.end(); process.exit(1); }
        execStream.on('data', function (d) { process.stdout.write(d); saida += d.toString(); });
        execStream.stderr.on('data', function (d) { process.stderr.write(d); saida += d.toString(); });
        execStream.on('close', function () {
          conn.end();
          gravarLog();
        });
      });
    });
  });
}).on('error', function (err) { console.error('SSH: ' + err.message); process.exit(1); })
  .connect({
    host: servidor, port: 22, username: sshUser, readyTimeout: 15000,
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

function gravarLog() {
  try {
    fs.mkdirSync(OUTDIR, { recursive: true });
    fs.writeFileSync(path.join(OUTDIR, logNome), saida);
    console.log('\n------------------------------------------------------------');
    console.log('Log salvo em: ' + path.join(OUTDIR, logNome));
  } catch (e) {
    // fallback: se /packages/dbo/coleta nao existir/for inacessivel (ex.: rodando fora
    // do poemdb01v), grava no diretorio atual para nao perder a coleta.
    try {
      fs.writeFileSync(logNome, saida);
      console.error('\nNao consegui gravar em ' + OUTDIR + ' (' + e.message + ').');
      console.error('Log salvo no diretorio atual: ' + path.resolve(logNome));
    } catch (e2) {
      console.error('\nFalha ao gravar o log: ' + e2.message);
    }
  }
}
