# op_fs.sh — ocupacao dos FILE SYSTEMS usados por softwares Oracle (banco + grid).
# Executado por SSH no proprio servidor (Canal B). POSIX sh (roda sob bash/ksh/sh).
#
# Descobre os ORACLE_HOME pelo oratab (entradas normais = DB; entradas '+...' como
# +ASM = GRID), resolve o file system de cada um via 'df' (ajustado por SO) e emite
# um JSON por home. O backend agrupa por mount. So a PRESENCA no oratab define o que
# e "software Oracle" — nao lista FS que nao hospedam home Oracle.

_j() { printf '%s\n' "$1" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g' | tr '\n\r' '  '; }

OS=$(uname -s 2>/dev/null)

if   [ -f /etc/oratab ];            then OT=/etc/oratab
elif [ -f /var/opt/oracle/oratab ]; then OT=/var/opt/oracle/oratab
else OT=""; fi

if [ -z "${OT}" ]; then
  printf '%s\n' "{\"os\":\"$(_j "${OS}")\",\"erro\":\"oratab_nao_encontrado\",\"filesystems\":[]}"
  exit 0
fi

# homes por tipo (linhas de comentario e vazias fora; '+...' = grid/ASM)
GRIDHOMES=$(grep '^+' "${OT}" 2>/dev/null | grep ':' | cut -d: -f2 | grep -v '^$' | sort -u)
DBHOMES=$(grep -v '^#' "${OT}" 2>/dev/null | grep ':' | grep -v '^+' | cut -d: -f2 | grep -v '^$' | sort -u)

TMP="/tmp/dbo_fs_$$.tmp"
> "${TMP}"

# df de um path -> "total_kb used_kb avail_kb pct fs mount" (normalizado por SO)
df_info() {
  _p="$1"
  case "${OS}" in
    AIX)
      # AIX: Filesystem 1024-blocks Free %Used Iused %Iused Mounted-on  (mostra FREE!)
      _l=$(df -k "${_p}" 2>/dev/null | tail -1)
      set -- ${_l}
      _tot="$2"; _free="$3"; _pct=$(echo "$4" | tr -d '%'); _fs="$1"; _mnt="$7"
      case "${_tot}"  in ''|*[!0-9]*) return 0;; esac
      case "${_free}" in ''|*[!0-9]*) _free=0;; esac
      _used=$(( _tot - _free ))
      echo "${_tot} ${_used} ${_free} ${_pct} ${_fs} ${_mnt}" ;;
    Linux)
      # -P forca formato POSIX (uma linha): FS 1k-blocks Used Avail Cap% Mount
      _l=$(df -Pk "${_p}" 2>/dev/null | tail -1)
      set -- ${_l}
      echo "$2 $3 $4 $(echo "$5" | tr -d '%') $1 $6" ;;
    *)
      # SunOS (e fallback): Filesystem kbytes used avail capacity Mounted-on
      _l=$(df -k "${_p}" 2>/dev/null | tail -1)
      set -- ${_l}
      echo "$2 $3 $4 $(echo "$5" | tr -d '%') $1 $6" ;;
  esac
}

emit() {
  _home="$1"; _tipo="$2"
  [ -d "${_home}" ] || return 0            # ignora entradas obsoletas do oratab
  _info=$(df_info "${_home}")
  [ -z "${_info}" ] && return 0
  set -- ${_info}
  _tot="$1"; _used="$2"; _av="$3"; _pct="$4"; _fs="$5"; _mnt="$6"
  case "${_tot}" in ''|*[!0-9]*) return 0;; esac
  case "${_used}" in ''|*[!0-9]*) _used=0;; esac
  case "${_av}"   in ''|*[!0-9]*) _av=0;; esac
  case "${_pct}"  in ''|*[!0-9]*) _pct=0;; esac
  printf '%s\n' "{\"home\":\"$(_j "${_home}")\",\"tipo\":\"${_tipo}\",\"fs\":\"$(_j "${_fs}")\",\"mount\":\"$(_j "${_mnt}")\",\"total_kb\":${_tot},\"used_kb\":${_used},\"avail_kb\":${_av},\"pct\":${_pct}}" >> "${TMP}"
}

for h in ${GRIDHOMES}; do emit "${h}" "GRID"; done
for h in ${DBHOMES};   do emit "${h}" "DB";   done

# monta o array JSON a partir do arquivo temporario
out='['
first=1
while IFS= read -r item; do
  [ -z "${item}" ] && continue
  if [ "${first}" = "1" ]; then first=0; else out="${out},"; fi
  out="${out}${item}"
done < "${TMP}"
out="${out}]"
rm -f "${TMP}"

printf '%s\n' "{\"os\":\"$(_j "${OS}")\",\"oratab\":\"$(_j "${OT}")\",\"filesystems\":${out}}"
