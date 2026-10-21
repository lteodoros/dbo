# Armazenar coleta para debug
f_out="/tmp/check_banco.out"
# Executa comandos SQL
function sql {
${ORACLE_HOME}/bin/sqlplus -s / AS SYSDBA << ENDSQL 2>/dev/null
WHENEVER SQLERROR EXIT 1
SET PAGESIZE 0 FEEDBACK OFF
$1
EXIT
ENDSQL
}

# Escapa caracteres especiais para JSON.
# Dois 'sed' encadeados por pipe, cada um com UM comando: o sed legado do
# Solaris/AIX nao lida bem com varios comandos num mesmo sed (nem com ';' nem
# com '-e' multiplo) — falha e a funcao retorna vazio, zerando todos os campos.
# Um comando por sed e 100% portavel (GNU/Solaris/AIX).
#
# IMPORTANTE (Solaris): o /usr/ccs/bin/sed NAO imprime a ultima linha se ela nao
# terminar em '\n'. Com 'printf %s' (sem newline) o sed descartava a linha inteira
# e devolvia vazio, zerando todos os campos no ssapl01. Por isso usamos
# 'printf %s\n' (com newline). O '\n' extra no fim e removido automaticamente
# pelo $(...) de quem chama _j — todas as chamadas ja sao "$(_j "...")".
_j() { printf '%s\n' "$1" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g'; }

# Arquivo temporario para acumular objetos JSON (compativel com ksh/AIX)
TMPJSON="/tmp/dbo_items_$$.tmp"
> "${TMPJSON}"

# Obtem processos pmon
SIDS_ATIVOS=$(ps -ef | grep _pmon_ | grep -v grep | awk '{print $1"_"$NF}' | cut -d'_' -f 1,4- | sort)

if [[ -z "${SIDS_ATIVOS}" ]]; then
  echo "[]" | tee ${f_out}
  chmod 777 ${f_out}
  ## rm -f "${TMPJSON}"
  exit 1
fi

# Localizacao do oratab varia por SO: Linux usa /etc/oratab; Solaris/AIX/HP-UX
# usam /var/opt/oracle/oratab. Se ORATAB nao veio do ambiente, testar os dois
# caminhos padrao e usar o primeiro que existir.
if [[ -z "${ORATAB}" ]]; then
  if [[ -f /etc/oratab ]]; then
    ORATAB=/etc/oratab
  elif [[ -f /var/opt/oracle/oratab ]]; then
    ORATAB=/var/opt/oracle/oratab
  else
    ORATAB=/etc/oratab
  fi
fi

for USER_SID in ${SIDS_ATIVOS}; do
  # Obtem sid e usuario do processo pmon
  F_SID=$(echo "${USER_SID}" |  cut -d'_' -f 2-)
  F_USER=$(echo "${USER_SID}" |  cut -d'_' -f 1)

  # Verificar existencia do arquivo oratab
  if [[ ! -f ${ORATAB} ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"oratab_inacessivel\"}" >> "${TMPJSON}"
    continue
  fi

  # Obtem variavel do arquivo oratab
  ORACLE_HOME=$(grep "^${F_SID}:" ${ORATAB} 2>/dev/null | head -1 | cut -d: -f2)
  if [[ -z "${ORACLE_HOME}" ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"instancia_nao_cadastrada_oratab\"}" >> "${TMPJSON}"
    continue
  fi

  # Configura variaveis de ambiente — EXPORTADAS antes do primeiro sqlplus.
  # Sem export, o processo filho 'sqlplus' nao recebe ORACLE_HOME/SID/libs e a
  # versao nao e detectada, resultando em 'sqlplus_inacessivel'. Isso varia por
  # servidor conforme o profile do SO exporta (ou nao) essas variaveis.
  export ORACLE_SID="${F_SID}"
  export ORACLE_HOME
  export PATH="${ORACLE_HOME}/bin:${PATH}"
  export LD_LIBRARY_PATH="${ORACLE_HOME}/lib:${LD_LIBRARY_PATH}"

  # Obtem versao do banco (caminho completo do sqlplus, por robustez).
  # Filtra pelo PADRAO NUMERICO da versao (X.X.X.X.X), nao por palavras em ingles:
  # em servidores com Oracle localizado (ex.: pt_BR) o sqlplus imprime "Desconectado"/
  # "Conectado" no lugar de "Disconnected"/"Connected", e o 11g nao tem linha "Version"
  # — 'egrep Disconnected|Version' zerava e caia em sqlplus_inacessivel. O 'tail -1'
  # continua pegando a versao mais precisa (ex.: linha 'Version 19.28' no 19c).
  S_VERSION=$(echo exit | "${ORACLE_HOME}/bin/sqlplus" '/ AS SYSDBA' | egrep '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' | tail -1)
  F_VERSION=$(echo $S_VERSION | awk 'match($0,/[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\./){print substr($0,RSTART,RLENGTH-1)}')
  if [[ -z "${F_VERSION}" ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"sqlplus_inacessivel\"}" >> "${TMPJSON}"
    continue
  fi
  F_VER=$(echo $F_VERSION | cut -d. -f1-2 | tr -d '.')

  # Avalia se instancia especial (cut -c compativel com ksh/AIX)
  F_DB=$(echo "${F_SID}" | cut -c1-4)
  if [[ ${F_DB} == "+APX" ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"instancia +APX\"}" >> "${TMPJSON}"
    continue
  fi
  if [[ ${F_DB} == "-MGM" ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"instancia -MGMTDB\"}" >> "${TMPJSON}"
    continue
  fi
  if [[ ${F_DB} == "+ASM" ]]; then
    echo "{\"status\":1,\"sid\":\"$(_j "${F_SID}")\",\"usuario\":\"$(_j "${F_USER}")\",\"oratab\":\"$(_j "${ORATAB}")\",\"oracle_home\":\"$(_j "${ORACLE_HOME}")\",\"versao\":\"Oracle Database $(_j "${F_VERSION}")\",\"nome_banco\":\"+ASM\",\"db_unique_name\":\"+ASM\",\"dbid\":\"\",\"log_mode\":\"\",\"cdb\":\"N\",\"characterset\":\"\",\"storage\":\"ASM\",\"porta_listener\":\"1549\"}" >> "${TMPJSON}"
    continue
  fi

  # Obtem variaveis do banco
  F_SELECT="SELECT name||':'||db_unique_name||':'||dbid||':'||log_mode||':'||'N' FROM v\$database"
  # sed para substituicao compativel com ksh/AIX (evita ${var/pat/rep} bash-only)
  if [[ $F_VER -ge 120 ]]; then
    F_SELECT=$(echo "${F_SELECT}" | sed "s/\'N\'/CDB/")
  fi

  export ORACLE_HOME=${ORACLE_HOME}
  export ORACLE_SID=${ORACLE_SID}

  TMPOUT=$(sql "SELECT
  (${F_SELECT})||':'||
  (SELECT value FROM v\$nls_parameters WHERE parameter='NLS_CHARACTERSET')||':'||
  (SELECT DECODE(SUBSTR(value,1,1), '+', 'ASM', 'FILE_SYSTEM') FROM v\$parameter WHERE name='control_files')
  from dual;
  ")
  F_NAME=$(echo "${TMPOUT}"    | cut -d: -f1 | tr '[:upper:]' '[:lower:]')
  F_UNIQUE=$(echo "${TMPOUT}"  | cut -d: -f2)
  F_DBID=$(echo "${TMPOUT}"    | cut -d: -f3)
  F_LOGMODE=$(echo "${TMPOUT}" | cut -d: -f4)
  F_CDB=$(echo "${TMPOUT}"     | cut -d: -f5)
  F_CHARSET=$(echo "${TMPOUT}" | cut -d: -f6)
  F_STORAGE=$(echo "${TMPOUT}" | cut -d: -f7)
  F_PORTA="1521"

  if [[ -z "${F_NAME}" ]]; then
    echo "{\"status\":0,\"sid\":\"$(_j "${F_SID}")\",\"motivo\":\"database_inacessivel\"}" >> "${TMPJSON}"
    continue
  fi

  echo "{\"status\":1,\"sid\":\"$(_j "${F_SID}")\",\"usuario\":\"$(_j "${F_USER}")\",\"oratab\":\"$(_j "${ORATAB}")\",\"oracle_home\":\"$(_j "${ORACLE_HOME}")\",\"versao\":\"Oracle Database $(_j "${F_VERSION}")\",\"nome_banco\":\"$(_j "${F_NAME}")\",\"db_unique_name\":\"$(_j "${F_UNIQUE}")\",\"dbid\":\"$(_j "${F_DBID}")\",\"log_mode\":\"$(_j "${F_LOGMODE}")\",\"cdb\":\"$(_j "${F_CDB}")\",\"characterset\":\"$(_j "${F_CHARSET}")\",\"storage\":\"$(_j "${F_STORAGE}")\",\"porta_listener\":\"${F_PORTA}\"}" >> "${TMPJSON}"
done

# Monta JSON array a partir do arquivo temporario e grava debug
output='['
first=1
while IFS= read -r item; do
  if [[ "${first}" = "1" ]]; then first=0; else output="${output},"; fi
  output="${output}${item}"
done < "${TMPJSON}"
## rm -f "${TMPJSON}"
output="${output}]"

echo "${output}" | tee ${f_out}
chmod 777 ${f_out}
#-------------------------------------------------------------------------------
