#!/bin/bash
_uname="$(uname)"
[[ "${_uname}" = "SunOS" ]] && USR="/usr/sbin" || USR="/usr/bin"
[[ "${_uname}" = "HP-UX" ]] && FQDN="Aliases" || FQDN="Name"
_full_hostname="$($USR/nslookup $(uname -n) | grep "${FQDN}" | awk '{print $2}')"
_hostname="${_full_hostname%%.*}"
_dominio="${_full_hostname#*.}"
_ip="$($USR/nslookup $(uname -n) | grep Address | tail -1 | awk '{print $2}')"
if [[ "${_uname}" = "Linux" ]]; then
  # Preferir o PRETTY_NAME do /etc/os-release (nome oficial do SO,
  # ex.: "Oracle Linux Server 9.8"). Fallback para /etc/redhat-release
  # em sistemas antigos que nao tenham os-release.
  _so=""
  if [[ -f /etc/os-release ]]; then
    _so=$(grep -E '^PRETTY_NAME=' /etc/os-release | head -1 | cut -d= -f2- | tr -d '"')
  fi
  if [[ -z "${_so}" ]]; then
    _sox=$(cat /etc/redhat-release)
    _soy=$(echo $_sox | sed -r 's/Enterprise |release |Server |AS |Update |Nahant |\(|\)//g')
    _so=$(echo $_soy | awk -F'[ ().]' '{print $3" "$1" "$2" "$4"."$5}')
  fi
  _cpu=$(grep -c ^processor /proc/cpuinfo)
  _mem=$(free -g | grep Mem | awk '{print $2}')
elif [[ "${_uname}" = "SunOS" ]]; then
  # Preferir PRETTY_NAME do /etc/os-release (Solaris 11.4+, ex.: "Oracle Solaris 11.4").
  # Fallback: 1a linha do /etc/release (Solaris mais antigo). Ultimo caso: "SunOS <uname -r>".
  # Evitar o ultimo: em Solaris 11.x o 'uname -r' e sempre "5.11" (kernel), inutil para
  # distinguir versao e colide com softwares que tenham "5.11" no nome (ex.: Red Hat 5.11).
  _so=""
  if [[ -f /etc/os-release ]]; then
    _so=$(grep '^PRETTY_NAME=' /etc/os-release | head -1 | cut -d= -f2- | tr -d '"')
  fi
  if [[ -z "${_so}" && -f /etc/release ]]; then
    _so=$(head -1 /etc/release | awk '{sub(/^ +/,""); sub(/ +$/,""); print}')
  fi
  [[ -z "${_so}" ]] && _so="${_uname} $(uname -r)"
  _cpu=$($USR/psrinfo | wc -l | tr -d ' ')
  _mem=$($USR/prtconf 2>/dev/null | grep 'Memory size:' | awk '{print $3 / 1024}')
elif [[ "${_uname}" = "AIX" ]]; then
  _so="${_uname} $(uname -v).$(uname -r)"
  _cpu=$(vmstat | grep 'System configuration' | awk -F' |=' '{print $4}')
  _mem=$(vmstat | grep 'System configuration' | awk -F' |=' '{print $6}' | tr -d 'MB' | awk '{print $1/1024}')
elif [[ "${_uname}" = "HP-UX" ]]; then
  _so="${_uname} $(uname -r)"
  rm -f /tmp/top; top -f /tmp/top
  _cpu=$(awk '/Cpu states:/, /---/ { if ($1 ~ /^[0-9]+$/) count++ } END { print count }' /tmp/top)
  _mem=$(grep "Memory:" /tmp/top | awk '{print int($2/1024/1024)}')
else
  _so="${_uname}"; _ip=""; _cpu=""; _mem=""
fi
if [[ "$(uname -n)" = "sidpx01.interno" ]]; then
  _hostname="sidpx01"; _dominio="telemar"; _ip="10.32.201.123"
fi
if [[ "$(uname -n)" = "soldx02" ]]; then
  _so=$(cat /etc/redhat-release)
fi

# Dois 'sed' encadeados por pipe, um comando cada: o sed legado do Solaris/AIX
# nao lida bem com varios comandos num mesmo sed (';' ou '-e') e retorna vazio.
#
# IMPORTANTE (Solaris): o /usr/ccs/bin/sed NAO imprime a ultima linha se ela nao
# terminar em '\n'. Com 'printf %s' (sem newline) o sed descartava a linha e
# devolvia vazio, zerando hostname/dominio/ip/so. Por isso 'printf %s\n'; o '\n'
# extra e removido pelo $(...) de quem chama (todas as chamadas sao "$(_j "...")").
_j() { printf '%s\n' "$1" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g'; }
[[ -n "${_cpu}" ]] && _cpu_j="${_cpu}" || _cpu_j="null"
[[ -n "${_mem}" ]] && _mem_j="${_mem}" || _mem_j="null"
f_out="/tmp/check_servidor.out"
printf '{"hostname":"%s","dominio":"%s","ip":"%s","so":"%s","cpu_cores":%s,"memoria_gb":%s}\n' \
  "$(_j "${_hostname}")" "$(_j "${_dominio}")" "$(_j "${_ip}")" "$(_j "${_so}")" "${_cpu_j}" "${_mem_j}" \
  | tee ${f_out}
chmod 777 ${f_out}
