# Start/Stop de instancia Oracle via OS auth (sqlplus / as sysdba).
# Executado por SSH no proprio servidor do banco (Canal B). Escrito em POSIX sh
# (roda sob bash/ksh/sh — o wrapper de invocacao escolhe o interpretador).
#
# Os valores abaixo sao INJETADOS pelo backend (routes/operacao.js) por
# substituicao de placeholder, ja VALIDADOS: ACAO e um literal do whitelist,
# ORACLE_SID casa /^[A-Za-z0-9_$#]+$/ e ORACLE_HOME nao contem aspas — por isso
# a atribuicao entre aspas simples e segura (nunca ha ' no valor).
ACAO='__ACAO__'
ORACLE_SID='__ORACLE_SID__'
ORACLE_HOME='__ORACLE_HOME__'

# Escapa para JSON (dois sed encadeados + newlines viram espaco — string JSON
# nao pode ter quebra de linha). printf '%s\n' garante a ultima linha no sed
# legado do Solaris (/usr/ccs/bin/sed). Ver gotcha-sed-solaris-newline.
_j() { printf '%s\n' "$1" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g' | tr '\n\r' '  '; }

# Se o inventario nao trouxe o ORACLE_HOME (placeholder vazio), resolve pelo
# oratab do PROPRIO servidor (fonte autoritativa) usando o SID — mesma logica da
# Descoberta. Linux: /etc/oratab; Solaris/AIX/HP-UX: /var/opt/oracle/oratab.
if [ -z "${ORACLE_HOME}" ]; then
  if   [ -f /etc/oratab ];            then ORATAB=/etc/oratab
  elif [ -f /var/opt/oracle/oratab ]; then ORATAB=/var/opt/oracle/oratab
  else ORATAB=/etc/oratab; fi
  ORACLE_HOME=$(grep "^${ORACLE_SID}:" "${ORATAB}" 2>/dev/null | head -1 | cut -d: -f2)
fi
if [ -z "${ORACLE_HOME}" ]; then
  printf '%s\n' "{\"ok\":0,\"acao\":\"$(_j "${ACAO}")\",\"ativo\":0,\"status\":\"\",\"erro\":\"oracle_home_nao_resolvido\",\"saida\":\"$(_j "SID ${ORACLE_SID} nao encontrado no oratab")\"}"
  exit 1
fi

export ORACLE_SID
export ORACLE_HOME
export PATH="${ORACLE_HOME}/bin:${PATH}"
export LD_LIBRARY_PATH="${ORACLE_HOME}/lib:${LD_LIBRARY_PATH}"

SQLPLUS="${ORACLE_HOME}/bin/sqlplus"

if [ ! -x "${SQLPLUS}" ]; then
  printf '%s\n' "{\"ok\":0,\"acao\":\"$(_j "${ACAO}")\",\"ativo\":0,\"status\":\"\",\"erro\":\"sqlplus_inacessivel\",\"saida\":\"$(_j "${SQLPLUS}")\"}"
  exit 1
fi

# roda um bloco SQL em sqlplus / as sysdba (idle-safe: conecta mesmo com o banco down)
run_sql() {
  "${SQLPLUS}" -s / AS SYSDBA <<ENDSQL 2>&1
SET PAGESIZE 0 FEEDBACK OFF HEADING OFF VERIFY OFF ECHO OFF
$1
EXIT
ENDSQL
}

# 1) executa a acao de disponibilidade (STATUS apenas avalia, sem ligar/desligar)
if [ "${ACAO}" = "START" ]; then
  ACT_OUT=$(run_sql "STARTUP")
elif [ "${ACAO}" = "STOP" ]; then
  ACT_OUT=$(run_sql "SHUTDOWN IMMEDIATE")
elif [ "${ACAO}" = "STATUS" ]; then
  ACT_OUT=""
else
  printf '%s\n' '{"ok":0,"acao":"","ativo":0,"status":"","erro":"acao_invalida","saida":""}'
  exit 1
fi

# 2) le o status resultante numa sessao separada.
#    Com o banco DOWN, o select falha (ORA-01034) e nao imprime linha 'ST:' —
#    ausencia de STATUS => instancia inativa.
ST_OUT=$(run_sql "SELECT 'ST:'||status FROM v\$instance;")
# tolera espaco/tab a esquerda (algumas config de sqlplus indentam a coluna) e
# remove espacos ao redor do valor — so a PRESENCA de status ja define ATIVO.
STATUS=$(printf '%s\n' "${ST_OUT}" | sed -n 's/^[ 	]*ST:[ 	]*//p' | head -1 | sed 's/[ 	]*$//')
if [ -n "${STATUS}" ]; then ATIVO=1; else ATIVO=0; fi

# 3) decide sucesso
OK=0
if [ "${ACAO}" = "START" ]; then
  [ "${STATUS}" = "OPEN" ] && OK=1     # sucesso quando terminou ABERTA
elif [ "${ACAO}" = "STOP" ]; then
  [ -z "${STATUS}" ] && OK=1           # sucesso quando nao responde mais (sem status)
else
  OK=1                                 # STATUS: a avaliacao em si teve sucesso
fi

SAIDA=$(printf '%s\n%s\n' "${ACT_OUT}" "${ST_OUT}")
printf '%s\n' "{\"ok\":${OK},\"acao\":\"$(_j "${ACAO}")\",\"ativo\":${ATIVO},\"status\":\"$(_j "${STATUS}")\",\"saida\":\"$(_j "${SAIDA}")\"}"
