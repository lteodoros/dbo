#!/bin/bash
# Verifica status de instâncias Oracle neste servidor.
# Uso: check_status.sh SID1 SID2 SID3 ...
# Saída: JSON array [{sid, inst_status, open_mode}, ...]

# Escape JSON portavel (Solaris/AIX):
# - um comando por sed encadeado por pipe (o sed legado nao aceita ';' nem '-e' multiplo);
# - printf '%s\n' (com newline): o /usr/ccs/bin/sed do Solaris descarta a ultima
#   linha se ela nao terminar em '\n', o que zerava a saida. O '\n' extra some no $(...).
_j() { printf '%s\n' "$1" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g'; }

ORATAB="${ORATAB:-/etc/oratab}"
TMPJSON="/tmp/dbo_sts_$$.tmp"
> "${TMPJSON}"

for SID in "$@"; do
  OHOME=$(grep "^${SID}:" "${ORATAB}" 2>/dev/null | head -1 | cut -d: -f2)
  if [ -z "${OHOME}" ]; then
    printf '{"sid":"%s","inst_status":"ORATAB_AUSENTE","open_mode":""}\n' "$(_j "${SID}")" >> "${TMPJSON}"
    continue
  fi
  if [ ! -x "${OHOME}/bin/sqlplus" ]; then
    printf '{"sid":"%s","inst_status":"SQLPLUS_AUSENTE","open_mode":""}\n' "$(_j "${SID}")" >> "${TMPJSON}"
    continue
  fi

  PREV_OH="${ORACLE_HOME}"
  PREV_SID="${ORACLE_SID}"
  PREV_PATH="${PATH}"
  PREV_LD="${LD_LIBRARY_PATH}"
  export ORACLE_HOME="${OHOME}"
  export ORACLE_SID="${SID}"
  export PATH="${OHOME}/bin:${PATH}"
  export LD_LIBRARY_PATH="${OHOME}/lib:${LD_LIBRARY_PATH}"

  RESULT=$(sqlplus -s / AS SYSDBA << 'ENDSQL' 2>/dev/null
WHENEVER SQLERROR EXIT 1
SET PAGESIZE 0 FEEDBACK OFF VERIFY OFF HEADING OFF ECHO OFF TRIMSPOOL ON
SELECT i.status||'|'||d.open_mode FROM v$instance i, v$database d;
EXIT
ENDSQL
)
  RC=$?
  # printf '%s\n' p/ o sed/awk do Solaris nao descartar a ultima linha (sem newline).
  # awk 'NF' remove linhas em branco (equivale a sed '/^[[:space:]]*$/d' porem sem
  # depender de classes POSIX [[:space:]], que o /usr/ccs/bin/sed nem sempre suporta).
  RESULT=$(printf '%s\n' "${RESULT}" | tr -d '\r' | awk 'NF' | tail -1)

  export ORACLE_HOME="${PREV_OH}"
  export ORACLE_SID="${PREV_SID}"
  export PATH="${PREV_PATH}"
  export LD_LIBRARY_PATH="${PREV_LD}"

  if [ "${RC}" -ne 0 ] || [ -z "${RESULT}" ]; then
    printf '{"sid":"%s","inst_status":"INACESSIVEL","open_mode":""}\n' "$(_j "${SID}")" >> "${TMPJSON}"
    continue
  fi

  INST_STATUS=$(printf '%s\n' "${RESULT}" | cut -d'|' -f1 | tr -d ' ')
  OPEN_MODE=$(printf '%s\n' "${RESULT}" | cut -d'|' -f2- | sed 's/^ *//' | sed 's/ *$//')

  printf '{"sid":"%s","inst_status":"%s","open_mode":"%s"}\n' \
    "$(_j "${SID}")" "$(_j "${INST_STATUS}")" "$(_j "${OPEN_MODE}")" >> "${TMPJSON}"
done

printf '['
first=1
while IFS= read -r line; do
  [ -z "${line}" ] && continue
  if [ "${first}" = "1" ]; then
    printf '%s' "${line}"
    first=0
  else
    printf ',%s' "${line}"
  fi
done < "${TMPJSON}"
printf ']'
## rm -f "${TMPJSON}"
