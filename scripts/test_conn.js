'use strict';
// Teste de conexao isolado — usa o MESMO driver do app. Permite comparar SID vs SERVICE_NAME.
//
// Uso (senha entre ASPAS SIMPLES para proteger o '#' do shell):
//   node scripts/test_conn.js <HOST> <PORT> <NOME> <USUARIO> '<SENHA>' [SID|SERVICE]
//
// Exemplos (mesmo HOST/nome, so muda o tipo — isola SID x SERVICE):
//   node scripts/test_conn.js brpctm10v 1521 PCTMARCHDG1 SYSTEM 'OraallMarch#2025c' SID
//   node scripts/test_conn.js brpctm10v 1521 PCTMARCHDG1 SYSTEM 'OraallMarch#2025c' SERVICE
//
// Nada e gravado; a senha so existe na linha de comando desta execucao.

const oracledb = require('oracledb');

// mesmo libDir do config/db.js (cliente Oracle 19c)
try { oracledb.initOracleClient({ libDir: '/u01/app/oracle/product/19.0.0/dbhome_1/lib' }); } catch (e) {}

const [, , host, port, nome, user, senha, tipoArg] = process.argv;
if (!host || !port || !nome || !user || senha === undefined) {
  console.error("Uso: node scripts/test_conn.js <HOST> <PORT> <NOME> <USUARIO> '<SENHA>' [SID|SERVICE]");
  process.exit(2);
}

const tipo  = String(tipoArg || 'SID').toUpperCase() === 'SERVICE' ? 'SERVICE_NAME' : 'SID';
const cdata = tipo === 'SERVICE_NAME' ? '(SERVICE_NAME=' + nome + ')' : '(SID=' + nome + ')';
const connectString =
  '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=' + host + ')(PORT=' + port + '))' +
  '(CONNECT_DATA=' + cdata + '))';

const opts = { user: user, password: senha, connectString: connectString };
if (String(user).trim().toUpperCase() === 'SYS') opts.privilege = oracledb.SYSDBA;

console.log('Conectando: user=' + user + ' sysdba=' + (opts.privilege ? 'sim' : 'nao') +
            ' senha_len=' + String(senha).length + ' tipo=' + tipo);
console.log('connectString=' + connectString);

(async () => {
  let conn;
  try {
    conn = await oracledb.getConnection(opts);
    const r = await conn.execute(
      "SELECT USER AS usuario, SYS_CONTEXT('USERENV','DB_NAME') AS db_name, " +
      "SYS_CONTEXT('USERENV','INSTANCE_NAME') AS instance_name, " +
      "(SELECT open_mode FROM v$database) AS open_mode, " +
      "(SELECT database_role FROM v$database) AS role FROM dual"
    );
    console.log('OK — conectou:', r.rows[0]);
  } catch (e) {
    console.error('FALHOU:', e.message);
  } finally {
    if (conn) { try { await conn.close(); } catch (e2) {} }
  }
})();
