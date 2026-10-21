'use strict';
// Diagnostico remoto do ambiente Oracle de um servidor — usa o MESMO caminho SSH
// (chave id_ed25519 + wrapper csh-safe /bin/sh -c) que routes/operacao.js (op_power.sh),
// entao reproduz fielmente o que o "Avaliar / Disponibilidade" enxerga.
//
// Coleta: identidade/shell do usuario SSH, SO, processos pmon (dono + SID exato),
// oratab, resolucao do ORACLE_HOME pelo SID e o resultado de 'sqlplus / as sysdba'
// (status da instancia). Serve para descobrir por que uma instancia aparece INATIVA.
//
// Uso (senha SSH entre ASPAS SIMPLES; use '-' para conectar so pela chave):
//   node scripts/diagnostico_remoto.js <HOST> <SSH_USER> <ORACLE_SID> [ORACLE_HOME|-] [SSH_SENHA]
//
// Exemplos:
//   node scripts/diagnostico_remoto.js brpsmg101v oracle tstsmg1
//   node scripts/diagnostico_remoto.js brpsmg101v oracle tstsmg1 - 'senhaSSH'
//   node scripts/diagnostico_remoto.js brpsmg101v oracle tstsmg1 /u01/app/oracle/product/19.0.0/dbhome_1
//
// Nada e gravado; a senha SSH so existe na linha de comando desta execucao.

const fs     = require('fs');
const Client = require('ssh2').Client;

const [, , host, sshUser, sid, homeArg, sshSenhaArg] = process.argv;
if (!host || !sshUser || !sid) {
  console.error("Uso: node scripts/diagnostico_remoto.js <HOST> <SSH_USER> <ORACLE_SID> [ORACLE_HOME|-] [SSH_SENHA]");
  process.exit(2);
}
const home     = (!homeArg || homeArg === '-') ? '' : homeArg;
const sshSenha = (!sshSenhaArg || sshSenhaArg === '-') ? null : sshSenhaArg;

// validacao leve (evita quebrar a atribuicao entre aspas simples no shell)
if (/'/.test(sid) || /'/.test(home)) { console.error('SID/ORACLE_HOME nao podem conter aspsimples'); process.exit(2); }

// ── payload de coleta (POSIX sh). Heredoc do SQL com delimitador ENTRE ASPAS
//    ('ENDSQL') para o shell NAO expandir o 'v$instance'. __SID__/__OH__ injetados. ──
const payloadLinhas = [
  "SID='__SID__'",
  "OH='__OH__'",
  "",
  'echo "===== 1. IDENTIDADE / SHELL ====="',
  'id 2>&1',
  'echo "USER=${USER}  LOGNAME=${LOGNAME}  SHELL=${SHELL}"',
  'echo',
  'echo "===== 2. SISTEMA ====="',
  'uname -a 2>&1',
  'echo',
  'echo "===== 3. PMON EM EXECUCAO (dono na 1a coluna, SID exato no ora_pmon_XXXX) ====="',
  "ps -ef 2>/dev/null | grep '[o]ra_pmon_'",
  'echo',
  'echo "===== 4. ORATAB ====="',
  'for f in /etc/oratab /var/opt/oracle/oratab; do',
  '  if [ -f "$f" ]; then echo "--- $f ---"; grep -v "^[ 	]*#" "$f" 2>/dev/null | grep -v "^[ 	]*$"; fi',
  'done',
  'echo',
  'echo "===== 5. RESOLUCAO DO ORACLE_HOME PARA O SID INFORMADO ====="',
  'echo "SID informado: [${SID}]"',
  'if [ -z "${OH}" ]; then',
  '  if   [ -f /etc/oratab ];            then OT=/etc/oratab;',
  '  elif [ -f /var/opt/oracle/oratab ]; then OT=/var/opt/oracle/oratab;',
  '  else OT=/etc/oratab; fi',
  '  OH=$(grep "^${SID}:" "${OT}" 2>/dev/null | head -1 | cut -d: -f2)',
  '  echo "ORACLE_HOME resolvido do oratab (${OT}): [${OH}]"',
  'else',
  '  echo "ORACLE_HOME informado: [${OH}]"',
  'fi',
  'if [ -z "${OH}" ]; then echo "!! ORACLE_HOME NAO resolvido — confira a CAIXA do SID vs oratab/pmon"; fi',
  'if [ -n "${OH}" ] && [ -x "${OH}/bin/sqlplus" ]; then echo "sqlplus: OK (${OH}/bin/sqlplus)"; else echo "sqlplus: NAO ENCONTRADO em [${OH}/bin/sqlplus]"; fi',
  'echo',
  'echo "===== 6. SQLPLUS / AS SYSDBA (com ORACLE_SID=${SID}) ====="',
  'if [ -n "${OH}" ] && [ -x "${OH}/bin/sqlplus" ]; then',
  '  ORACLE_SID=${SID};  export ORACLE_SID',
  '  ORACLE_HOME=${OH};  export ORACLE_HOME',
  '  PATH=${OH}/bin:${PATH};                      export PATH',
  '  LD_LIBRARY_PATH=${OH}/lib:${LD_LIBRARY_PATH}; export LD_LIBRARY_PATH',
  '  "${OH}/bin/sqlplus" -s / AS SYSDBA <<\'ENDSQL\' 2>&1',
  'SET PAGESIZE 0 FEEDBACK OFF HEADING OFF VERIFY OFF ECHO OFF',
  "SELECT 'INSTANCE_STATUS='||status FROM v$instance;",
  "SELECT 'DB_NAME='||name||' OPEN_MODE='||open_mode||' ROLE='||database_role FROM v$database;",
  "SELECT 'ENV_INSTANCE_NAME='||SYS_CONTEXT('USERENV','INSTANCE_NAME') FROM dual;",
  'EXIT',
  'ENDSQL',
  'else',
  '  echo "PULADO — sqlplus indisponivel (veja secao 5)"',
  'fi',
  'echo',
  'echo "===== FIM ====="'
];

// injeta os valores (funcao, nao string — evita $1/$& do String.replace com SID contendo $)
const payload = payloadLinhas.join('\n')
  .replace('__SID__', function () { return sid; })
  .replace('__OH__',  function () { return home; });

// ── SSH: sobe via SFTP e executa com o wrapper csh-safe (igual operacao.js) ──
let privateKey;
try { privateKey = fs.readFileSync('/home/oracle/.ssh/id_ed25519'); } catch (e) {}

const scriptRemoto = '/tmp/dbo_diag_' + Date.now() + '.sh';
const inner =
  '. /etc/profile >/dev/null 2>&1; . $HOME/.profile >/dev/null 2>&1; ' +
  'PATH=/usr/xpg4/bin:/usr/bin:/bin:/usr/ccs/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH; export PATH; ' +
  'if [ -x /usr/bin/bash ]; then B=/usr/bin/bash; ' +
  'elif [ -x /bin/bash ]; then B=/bin/bash; ' +
  'elif [ -x /usr/bin/ksh ]; then B=/usr/bin/ksh; ' +
  'elif [ -x /bin/ksh ]; then B=/bin/ksh; ' +
  'else B=/bin/sh; fi; ' +
  '"$B" ' + scriptRemoto + '; rm -f ' + scriptRemoto;
const cmd = "/bin/sh -c '" + inner + "'";

console.log('== Diagnostico remoto ==');
console.log('host=' + host + '  ssh_user=' + sshUser + '  sid=' + sid +
            '  home=' + (home || '(auto via oratab)') + '  chave=' + (privateKey ? 'sim' : 'nao') +
            '  senha_ssh=' + (sshSenha ? 'sim' : 'nao'));
console.log('------------------------------------------------------------');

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
        execStream.on('data', function (d) { process.stdout.write(d); });
        execStream.stderr.on('data', function (d) { process.stderr.write(d); });
        execStream.on('close', function () { conn.end(); });
      });
    });
  });
}).on('error', function (err) { console.error('SSH: ' + err.message); process.exit(1); })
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
