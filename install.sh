#!/bin/sh
# Official one-click installer for RustDesk Console.
# Supports Docker Compose (Linux amd64/arm64, macOS) and Linux systemd (x64/arm64, glibc/musl).
#
# Usage:
#   Linux: curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
#   macOS: curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh

set -eu

REPO="databk/rustdesk-console"
DEFAULT_REF="main"
DEFAULT_LINUX_DIR="/opt/rustdesk-console"
ACR_REGISTRY="crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com"
INSTALLER_UA="rustdesk-console-installer/1"

TMP_DIR=""
MODE="auto"; ASSUME_YES=0; DRY_RUN=0; GIT_REF="$DEFAULT_REF"
UI_LANG="en"; LANG_SET=0
INSTALL_DIR=""; DIR_SET=0; PROFILES=""; PROFILES_SET=0
WEB_PORT="21114"; WEB_BIND=""; WEB_PORT_SPEC="21114"; WEB_PORT_SET=0
REGISTRY="docker.io"; REGISTRY_SET=0; RELAY_ADDRESS=""
DB_TYPE="sqlite"; DB_HOST="localhost"; DB_PORT="3306"
DB_USERNAME="rustdesk_console"; DB_DATABASE="rustdesk_console"; DB_PASSWORD_VALUE=""
MYSQL_EXCLUSIVE_SCHEMA=0; HTTPS_PROXY_VALUE=""; GH_TOKEN_VALUE=""
NO_PROXY_VALUE="localhost,127.0.0.1"; NO_PROXY_SET=0; INSTALL_DOCKER=0; NO_START=0
BACKEND_TAG="latest"; WEB_TAG="latest"; CONFIG_FILE=""
DOCKER_FLAGS_USED=0; SYSTEMD_FLAGS_USED=0
OS_NAME=""; HOST_ARCH=""; DOCKER_ARCH=""; HOST_LIBC=""; PKG_MANAGER=""; HOST_IP=""; HOST_IP_PRIVATE=0
PROXY_SUGGEST=""; PROXY_SUGGEST_KIND=""
HAS_DOCKER=0; DOCKER_STATE="missing"; HAS_SYSTEMD=0; FW_NAME=""; HAS_HBB_CONFLICT=0; WB_PORT_CHK=""; WB_PORT_USED=0; INTERACTIVE=0
EXIST_KIND=""; EXIST_DIR=""; EXIST_FILE=""; EXIST_FILES=""; EXIST_PROJECT=""; EXIST_RUNNING=0; EXIST_TOTAL=0; EXIST_SKIP=0; EXIST_HAS_EXTRA=0
EXIST_VER=""; LATEST_VER=""; EXIST_UPDATE=0; EXIST_HOST="127.0.0.1"; EXIST_PORT="21114"; EXIST_REG=""; EXIST_PROFILES=""
EXIST_HELP_CTX=""; TS_HELP_FN=""; TS_DOCK_FN=""

# Terminal / TUI runtime state (always restored by tui_leave on EXIT/INT/TERM)
USE_COLOR=0; USE_UTF8=0; TUI_ACTIVE=0; TUI_ALT_ACTIVE=0; TUI_RAW_READY=0; TUI_SPLIT=0
TUI_ROWS=30; TUI_COLS=100; UI_RIGHT_W=41; UI_RCOL=76; WB_EDIT_ROW=1; WB_EDIT_COL=21; WB_EDIT_LIM=22
TUI_SAVED_TTY=""; TUI_KEY=""; TUI_RESULT=""
WB_ROWS=""; WB_SEL_ID=""; WB_EDITING=""; WB_EL=""; WB_ER=""; WB_EOFF=0; WB_EDIT_SECRET=0; WB_ERR=""
H1=""; H2=""; H3=""; H4=""; H5=""; H6=""; H7=""; H8=""; H9=""
WB_EDIT_VIEW=""; WB_EDIT_VLEN=0; WB_EDIT_COFF=0
C_RST=""; C_BDR=""; C_HERO=""; C_PRI=""; C_CYAN=""; C_BLUE=""; C_SOFT=""; C_TAB=""
C_OK=""; C_WARN=""; C_ERR=""; C_MUTED=""; C_WHITE=""; C_PILL=""; C_CTA=""; C_EDIT=""; C_ERRBG=""
C_KEY=""; C_CH_B=""; C_CH_S=""; C_CH_T=""; C_CH_G=""; C_CH_V=""
C_EL=""; C_ED=""
G_TL="+"; G_TR="+"; G_BL="+"; G_BR="+"; G_ML="+"; G_MR="+"; G_VL="|"; G_HL="-"; G_DIAM="*"; G_ON="*"; G_OFF="o"
G_PTR=">"; G_OK="OK"; G_ERR="X"; G_WARN="!"; G_BAR_F="#"; G_BAR_E="."; G_PLAY=">"
G_LT="<"; G_RT=">"; G_STAR="*"; G_CUR="|"
UI_RULE=""; UI_RULE_W=72

L() { if [ "$UI_LANG" = "zh" ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
log_info() { if [ "$USE_COLOR" = 1 ]; then printf '  %s%s%s %s\n' "$C_PRI" "$G_DIAM" "$C_RST" "$1"; else printf '[INFO] %s\n' "$1"; fi; }
log_ok() { if [ "$USE_COLOR" = 1 ]; then printf '  %s%s%s %s\n' "$C_OK" "$G_OK" "$C_RST" "$1"; else printf '[OK] %s\n' "$1"; fi; }
log_warn() { if [ "$USE_COLOR" = 1 ]; then printf '  %s%s%s %s\n' "$C_WARN" "$G_WARN" "$C_RST" "$1" >&2; else printf '[WARN] %s\n' "$1" >&2; fi; }
log_err() { if [ "$USE_COLOR" = 1 ]; then printf '  %s%s%s %s\n' "$C_ERR" "$G_ERR" "$C_RST" "$1" >&2; else printf '[ERROR] %s\n' "$1" >&2; fi; }
die() { tui_leave; log_err "$1"; exit 1; }

tui_leave() {
  C_EL=""; C_ED=""
  if [ -n "${TUI_SAVED_TTY:-}" ]; then
    if [ "$TUI_ACTIVE" = 1 ]; then stty "$TUI_SAVED_TTY" <&4 2>/dev/null || stty echo icanon <&4 2>/dev/null || true
    else stty "$TUI_SAVED_TTY" </dev/tty 2>/dev/null || true
    fi
    TUI_SAVED_TTY=""
  fi
  if [ "$TUI_ALT_ACTIVE" = 1 ]; then
    if [ "$TUI_ACTIVE" = 1 ]; then printf '\033[?25h\033[?1049l' >&3 2>/dev/null || true
    else printf '\033[?25h\033[?1049l' >/dev/tty 2>/dev/null || true
    fi
    TUI_ALT_ACTIVE=0
  elif [ "$TUI_ACTIVE" = 1 ]; then printf '\033[?25h' >&3 2>/dev/null || true
  fi
  if [ "$TUI_ACTIVE" = 1 ]; then TUI_ACTIVE=0; exec 3>&-; exec 4<&-; fi
}

cleanup() { tui_leave; if [ -n "${TMP_DIR:-}" ] && [ -d "$TMP_DIR" ]; then rm -rf "$TMP_DIR" 2>/dev/null || true; fi; }
on_sigint() { cleanup; exit 130; }
on_sigterm() { cleanup; exit 143; }

usage() {
  cat <<'EOF'
RustDesk Console One-Click Installer

Usage:
  Linux: curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
  macOS: curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
  Flags: sh install.sh [OPTIONS]

General options:
  --lang <zh|en>                   Installer UI language (default: interactive picker; CLI default: en)
  --mode <auto|docker|systemd>     Deployment mode (default: auto; non-interactive uses docker)
  -y, --yes                        Non-interactive mode; accept defaults for unspecified options
  --dry-run                        Print the resolved plan without modifying the host
  --ref <git-ref>                  Git ref for docker-compose.yml / .env.example (default: main)
  -h, --help                       Show this help text and exit

Docker Compose options (--mode docker):
  --dir <path>                     Install directory (default: /opt/rustdesk-console on Linux, ~/rustdesk-console on macOS)
  --port <port|ip:port>            Web UI port or bind address (default: 21114; e.g. 8080 or 127.0.0.1:21114)
  --profiles <list>                Compose profiles: none, server, updater, server,updater
  --registry <name>                Official registry: docker (docker.io), ghcr (ghcr.io), acr
  --relay-address <host:port>      Public relay address (required when --profiles includes server)
  --db-type <type>                 Database engine: sqlite (default), mysql, mariadb
  --db-host <host>                 MySQL/MariaDB host (default: localhost)
  --db-port <port>                 MySQL/MariaDB port (default: 3306)
  --db-user <user>                 MySQL/MariaDB username (default: rustdesk_console)
  --db-name <name>                 MySQL/MariaDB database name (default: rustdesk_console)
  --mysql-exclusive-schema         Confirm dedicated schema (required for MySQL/MariaDB + updater)
  --https-proxy <url>              HTTPS proxy for optional updater manifest checks
  --no-proxy <list>                NO_PROXY bypass list for updater (default: localhost,127.0.0.1)
  --install-docker                 Install Docker Engine automatically if missing (Linux root)
  --no-start                       Write files only; do not pull or start containers
  Note: Pass secrets via env vars DB_PASSWORD / CONSOLE_GITHUB_TOKEN (with sudo: sudo --preserve-env=DB_PASSWORD ...) or interactively.

Linux systemd options (--mode systemd):
  --backend-tag <tag>              Official stable backend release tag (default: latest)
  --web-tag <tag>                  Official stable web release tag (default: latest)
  --config <path>                  Initial KEY=value backend config file for install-linux.sh
EOF
}

require_value() { [ "$#" -ge 2 ] && [ -n "$2" ] || die "Option $1 requires a non-empty value."; }

check_single_line() {
  _csl_nl='
'
  _csl_cr="$(printf '\r')"
  case "$2" in *"$_csl_nl"*|*"$_csl_cr"*) die "$1 must not contain newline characters." ;; esac
}

normalize_lang() {
  check_single_line "--lang" "$1"
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in zh|zh-cn|zh_cn|cn) UI_LANG="zh" ;; en|en-us|en_us) UI_LANG="en" ;; *) die "Invalid --lang '$1'. Allowed values: zh, en." ;; esac
}
validate_ref() { check_single_line "--ref" "$1"; case "$1" in ""|-*|/*|*/|*..*|*//*|*[!A-Za-z0-9._/-]*) die "Invalid --ref value: $1" ;; esac; }
validate_tag() { check_single_line "$1" "$2"; [ "$2" = "latest" ] && return 0; printf '%s\n' "$2" | grep -Eq '^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || die "$1 accepts only 'latest' or an official stable release tag (e.g. 1.15.0)."; }
validate_port() { printf '%s\n' "$2" | grep -Eq '^[1-9][0-9]{0,4}$' && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] || die "$1 must be a valid TCP port (1-65535)."; }

validate_ipv4_addr() {
  printf '%s\n' "$1" | grep -Eq '^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$' || return 1
  _via_old="$IFS"; IFS='.'
  # shellcheck disable=SC2086
  set -- $1
  IFS="$_via_old"
  [ "$1" -le 255 ] && [ "$2" -le 255 ] && [ "$3" -le 255 ] && [ "$4" -le 255 ]
}

validate_web_port() {
  check_single_line "--port" "$1"
  [ -n "$1" ] || die "--port must not be empty (e.g. 21114, 8080, or 127.0.0.1:21114)."
  case "$1" in
    \[*\]:*)
      _vwp_h="${1#\[}"; _vwp_h="${_vwp_h%%\]:*}"; _vwp_p="${1##*\]:}"
      if ! printf '%s\n' "$_vwp_h" | grep -Eq '^[0-9A-Fa-f:]*:[0-9A-Fa-f:]*$'; then
        die "Invalid --port bind IPv6 address '$1' (e.g. [::1]:21114)."
      fi
      validate_port "--port" "$_vwp_p"
      WEB_BIND="[$_vwp_h]"; WEB_PORT="$_vwp_p"; WEB_PORT_SPEC="${WEB_BIND}:${WEB_PORT}" ;;
    *:*)
      _vwp_h="${1%%:*}"; _vwp_p="${1##*:}"
      validate_ipv4_addr "$_vwp_h" || die "Invalid --port bind IP '$1' (e.g. 8080, 127.0.0.1:21114, or [::1]:21114)."
      validate_port "--port" "$_vwp_p"
      WEB_BIND="$_vwp_h"; WEB_PORT="$_vwp_p"; WEB_PORT_SPEC="${WEB_BIND}:${WEB_PORT}" ;;
    *)
      validate_port "--port" "$1"
      WEB_BIND=""; WEB_PORT="$1"; WEB_PORT_SPEC="$1" ;;
  esac
}

normalize_registry() {
  check_single_line "--registry" "$1"
  case "$1" in
    docker|docker.io) REGISTRY="docker.io" ;;
    ghcr|ghcr.io) REGISTRY="ghcr.io" ;;
    acr|aliyun|"$ACR_REGISTRY") REGISTRY="$ACR_REGISTRY" ;;
    *) die "Unsupported --registry '$1'. Official registries: docker (docker.io), ghcr (ghcr.io), acr ($ACR_REGISTRY)." ;;
  esac
}

normalize_profiles() {
  check_single_line "--profiles" "$1"
  _np_server=0; _np_updater=0
  if [ -z "$1" ] || [ "$1" = "none" ]; then PROFILES=""; return 0; fi
  _np_old_ifs="$IFS"; set -f; IFS=','
  # shellcheck disable=SC2086
  set -- $1
  set +f; IFS="$_np_old_ifs"
  for _np_item in "$@"; do
    case "$_np_item" in
      server) _np_server=1 ;; updater) _np_updater=1 ;; "") ;;
      *) die "Unsupported profile '$_np_item'. Allowed values: none, server, updater, server,updater." ;;
    esac
  done
  if [ "$_np_server" = 1 ] && [ "$_np_updater" = 1 ]; then PROFILES="server,updater"
  elif [ "$_np_server" = 1 ]; then PROFILES="server"
  elif [ "$_np_updater" = 1 ]; then PROFILES="updater"
  else PROFILES=""
  fi
}

profiles_include() { case ",${PROFILES}," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

toggle_csv_item() {
  case ",$1," in
    *",$2,"*) printf '%s\n' ",$1," | sed "s/,$2,/,/g; s/^,//; s/,$//" ;;
    *) if [ -n "$1" ]; then printf '%s,%s' "$1" "$2"; else printf '%s' "$2"; fi ;;
  esac
}

validate_relay_address() {
  check_single_line "--relay-address" "$1"
  [ -n "$1" ] || die "RUSTDESK_RELAY_ADDRESS is required when the 'server' profile is enabled."
  case "$1" in -*|*[[:space:]]*|*\"*|*\'*|*\$*|*\\*|*\;*)
    die "Invalid --relay-address '$1': must be host:port (e.g. relay.example.com:21117)." ;; esac
  case "$1" in
    \[*\]:*)
      _vra_h="${1#\[}"; [ -n "${_vra_h%%\]:*}" ] || die "Invalid --relay-address '$1': empty IPv6 host."
      validate_port "--relay-address port" "${1##*\]:}" ;;
    \[*\])
      _vra_h="${1#\[}"; [ -n "${_vra_h%\]}" ] || die "Invalid --relay-address '$1': empty IPv6 host." ;;
    *:*:*) die "Invalid --relay-address '$1': bracket IPv6 addresses as [addr]:port." ;;
    *:*)
      [ -n "${1%%:*}" ] || die "Invalid --relay-address '$1': host is required before :port."
      validate_port "--relay-address port" "${1##*:}" ;;
  esac
}

validate_proxy_url() {
  check_single_line "--https-proxy" "$1"
  case "$1" in ""|http://*|https://*) ;; *) die "--https-proxy must start with http:// or https://." ;; esac
  case "$1" in *[[:space:]]*) die "--https-proxy must not contain whitespace." ;; esac
}

redact_url_userinfo() { printf '%s\n' "$1" | sed -E 's#^([a-zA-Z]+://)[^/]+@#\1***@#'; }

validate_install_dir() {
  _vid_dir="$1"
  check_single_line "--dir" "$_vid_dir"
  [ -n "$_vid_dir" ] || die "--dir must not be empty."
  while [ "$_vid_dir" != "/" ] && [ "${_vid_dir%/}" != "$_vid_dir" ]; do _vid_dir="${_vid_dir%/}"; done
  [ "$_vid_dir" != "/" ] || die "Refusing to install into filesystem root '/'."
  INSTALL_DIR="$_vid_dir"
}

detect_bitness_linux() {
  if command -v getconf >/dev/null 2>&1; then
    _dbl_bits="$(getconf LONG_BIT 2>/dev/null || true)"
    if [ "$_dbl_bits" = "32" ] || [ "$_dbl_bits" = "64" ]; then printf '%s\n' "$_dbl_bits"; return 0; fi
  fi
  if [ -r /proc/self/exe ] && command -v dd >/dev/null 2>&1 && command -v od >/dev/null 2>&1; then
    _dbl_class="$(dd if=/proc/self/exe bs=1 skip=4 count=1 2>/dev/null | od -An -tx1 2>/dev/null | tr -d ' \t\r\n' || true)"
    case "$_dbl_class" in 01) printf '32\n'; return 0 ;; 02) printf '64\n'; return 0 ;; esac
  fi
  printf 'unknown\n'
}

detect_libc_linux() {
  if command -v getconf >/dev/null 2>&1; then
    case "$(getconf GNU_LIBC_VERSION 2>/dev/null || true)" in glibc*|GLIBC*) printf 'glibc\n'; return 0 ;; esac
  fi
  if command -v ldd >/dev/null 2>&1; then
    if ldd --version 2>&1 | grep -qi musl; then printf 'musl\n'; return 0; fi
    if ldd --version 2>&1 | grep -Eqi 'glibc|gnu libc'; then printf 'glibc\n'; return 0; fi
  fi
  for _dll_ld in /lib/ld-musl-*.so.1 /usr/lib/ld-musl-*.so.1; do
    if [ -e "$_dll_ld" ]; then printf 'musl\n'; return 0; fi
  done
  printf 'glibc\n'
}

is_private_ipv4() {
  case "$1" in
    10.*|192.168.*|169.254.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*) return 0 ;;
    *) return 1 ;;
  esac
}

nearest_existing_dir() {
  _ned_p="$1"
  while [ ! -e "$_ned_p" ] && [ "$_ned_p" != "/" ] && [ "$_ned_p" != "." ]; do _ned_p="$(dirname -- "$_ned_p")"; done
  printf '%s' "$_ned_p"
}

dir_writable() { _dw_p="$(nearest_existing_dir "$1")"; [ -d "$_dw_p" ] && [ -w "$_dw_p" ]; }
count_lines() { [ -n "$1" ] || { printf '0'; return 0; }; printf '%s\n' "$1" | grep -c . || true; }

port_in_use() {
  _piu_p="$1"; _piu_pr="${2:-tcp}"; _piu_sf="-ltn"
  if [ "$_piu_pr" = "udp" ]; then _piu_sf="-lun"; fi
  if command -v ss >/dev/null 2>&1; then
    ss "$_piu_sf" 2>/dev/null | grep -Eq "[:.]${_piu_p}[[:space:]]"; return $?
  elif [ "$OS_NAME" = "linux" ] && command -v netstat >/dev/null 2>&1; then
    netstat "$_piu_sf" 2>/dev/null | grep -Eq "[:.]${_piu_p}[[:space:]]"; return $?
  fi
  return 1
}

semver_lt() {
  printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || return 1
  printf '%s\n' "$2" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || return 1
  _sl_a1="${1%%.*}"; _sl_ar="${1#*.}"; _sl_a2="${_sl_ar%%.*}"; _sl_a3="${_sl_ar#*.}"
  _sl_b1="${2%%.*}"; _sl_br="${2#*.}"; _sl_b2="${_sl_br%%.*}"; _sl_b3="${_sl_br#*.}"
  if [ "$_sl_a1" -ne "$_sl_b1" ]; then [ "$_sl_a1" -lt "$_sl_b1" ]; return $?; fi
  if [ "$_sl_a2" -ne "$_sl_b2" ]; then [ "$_sl_a2" -lt "$_sl_b2" ]; return $?; fi
  [ "$_sl_a3" -lt "$_sl_b3" ]
}

read_env_safe_key() {
  [ -r "$1" ] || return 0
  _res_v="$(tr -d '\r' < "$1" | sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" | sed -n '$p' | sed 's/[[:space:]]*$//' || true)"
  case "$_res_v" in
    \"*)
      _res_v="$(printf '%s\n' "$_res_v" | sed 's/\([^\\]\)"[[:space:]][[:space:]]*#.*$/\1"/')"
      case "$_res_v" in \"*\") _res_v="${_res_v#\"}"; _res_v="${_res_v%\"}"; _res_v="$(printf '%s\n' "$_res_v" | sed 's/\$\$/\$/g; s/\\"/"/g; s/\\\\/\\/g')" ;; esac ;;
    \'*)
      _res_v="$(printf '%s\n' "$_res_v" | sed "s/'[[:space:]][[:space:]]*#.*$/'/")"
      case "$_res_v" in \'*\') _res_v="${_res_v#\'}"; _res_v="${_res_v%\'}" ;; esac ;;
    *) _res_v="$(printf '%s\n' "$_res_v" | sed 's/[[:space:]]#.*$//; s/[[:space:]]*$//')" ;;
  esac
  printf '%s' "$_res_v"
}

reg_short_label() {
  case "$1" in ""|docker.io) printf 'docker.io' ;; "$ACR_REGISTRY") L "阿里云 ACR" "Alibaba ACR" ;; *) printf '%s' "$1" ;; esac
}

probe_host_for_bind() {
  case "${1:-}" in ""|0.0.0.0|\[::\]|::|\[0:0:0:0:0:0:0:0\]) printf '127.0.0.1' ;; *) printf '%s' "$1" ;; esac
}

probe_local_version() {
  _plv_url="http://${2:-127.0.0.1}:${1:-21114}/api/system-update/health"; _plv_body=""
  if command -v curl >/dev/null 2>&1; then
    _plv_body="$(unset HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy; curl -g --noproxy '*' -fsS --max-time 2 "$_plv_url" 2>/dev/null || true)"
  elif command -v wget >/dev/null 2>&1; then
    _plv_body="$(unset HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy; wget -q -T 2 -O - "$_plv_url" 2>/dev/null || true)"
  elif command -v python3 >/dev/null 2>&1; then
    _plv_body="$(run_py_helper probe_body "$_plv_url" 2>/dev/null || true)"
  fi
  _plv_v="$(printf '%s\n' "$_plv_body" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | sed -n '1p' || true)"
  _plv_v="${_plv_v#v}"
  if [ -n "$_plv_v" ] && [ "$_plv_v" != "unknown" ]; then printf '%s' "$_plv_v"; fi
}

fetch_latest_version_once() {
  _flv_url="https://github.com/$REPO/releases/latest"; _flv_loc=""; _flv_prx="${1:-}"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$_flv_prx" ]; then
      _flv_loc="$(HTTPS_PROXY="$_flv_prx" https_proxy="$_flv_prx" curl --proto =https --tlsv1.2 -fsSI --connect-timeout 3 --max-time 5 -A "$INSTALLER_UA" -o /dev/null -w '%{redirect_url}' "$_flv_url" 2>/dev/null || true)"
    else
      _flv_loc="$(curl --proto =https --tlsv1.2 -fsSI --connect-timeout 2 --max-time 4 -A "$INSTALLER_UA" -o /dev/null -w '%{redirect_url}' "$_flv_url" 2>/dev/null || true)"
    fi
  elif command -v wget >/dev/null 2>&1 && wget --help 2>&1 | grep -q -- '--https-only'; then
    if [ -n "$_flv_prx" ]; then
      _flv_loc="$(HTTPS_PROXY="$_flv_prx" https_proxy="$_flv_prx" wget --https-only --secure-protocol=TLSv1_2 --max-redirect=0 -S --spider -T 4 -U "$INSTALLER_UA" "$_flv_url" 2>&1 | sed -n 's/^[[:space:]]*[Ll]ocation:[[:space:]]*\([^[:space:]]*\).*/\1/p' | sed -n '1p' || true)"
    else
      _flv_loc="$(wget --https-only --secure-protocol=TLSv1_2 --max-redirect=0 -S --spider -T 3 -U "$INSTALLER_UA" "$_flv_url" 2>&1 | sed -n 's/^[[:space:]]*[Ll]ocation:[[:space:]]*\([^[:space:]]*\).*/\1/p' | sed -n '1p' || true)"
    fi
  fi
  case "$_flv_loc" in
    "https://github.com/$REPO/releases/tag/"*)
      _flv_t="${_flv_loc##*/}"; _flv_t="${_flv_t#v}"
      if printf '%s\n' "$_flv_t" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then LATEST_VER="$_flv_t"; return 0; fi ;;
  esac
  return 1
}

detect_exist_proxy() {
  _dep_p=""
  if [ -n "$EXIST_DIR" ] && [ -r "$EXIST_DIR/.env" ]; then _dep_p="$(read_env_safe_key "$EXIST_DIR/.env" HTTPS_PROXY)"; fi
  if [ -z "$_dep_p" ] && [ "$DOCKER_STATE" = "ready" ] && [ -n "$EXIST_FILE" ]; then
    _dep_uid="$(exist_compose ps -a -q updater 2>/dev/null | sed -n '1p' || true)"
    if [ -n "$_dep_uid" ]; then
      _dep_p="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$_dep_uid" 2>/dev/null | sed -n 's/^HTTPS_PROXY=//p' | sed -n '1p' || true)"
    fi
  fi
  case "$_dep_p" in
    http://*|https://*) case "$_dep_p" in *[[:space:]]*) return 1 ;; *) printf '%s' "$_dep_p"; return 0 ;; esac ;;
  esac
  return 1
}

detect_proxy_suggest() {
  PROXY_SUGGEST=""; PROXY_SUGGEST_KIND=""
  _dps_env="${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}"
  case "$_dps_env" in
    http://*|https://*)
      case "$_dps_env" in *[[:space:]]*) ;; *) PROXY_SUGGEST="$_dps_env"; PROXY_SUGGEST_KIND="env"; return 0 ;; esac ;;
  esac
  if _dps_ex="$(detect_exist_proxy)"; then
    PROXY_SUGGEST="$_dps_ex"; PROXY_SUGGEST_KIND="env"; return 0
  fi
  if [ "$DRY_RUN" != 1 ]; then
    for _dps_p in 7890 7897 7891 10809 20171; do
      if port_in_use "$_dps_p" tcp; then
        PROXY_SUGGEST="http://${HOST_IP:-127.0.0.1}:${_dps_p}"; PROXY_SUGGEST_KIND="port"; return 0
      fi
    done
  fi
  PROXY_SUGGEST="http://${HOST_IP:-192.168.1.1}:7890"; PROXY_SUGGEST_KIND="tpl"
}

fetch_latest_version() {
  LATEST_VER=""
  if fetch_latest_version_once ""; then return 0; fi
  if [ -z "${HTTPS_PROXY:-}${https_proxy:-}${ALL_PROXY:-}${all_proxy:-}" ]; then
    if _flv_fb="$(detect_exist_proxy)"; then fetch_latest_version_once "$_flv_fb" || true; fi
  fi
}

detect_version_status() {
  EXIST_VER=""; EXIST_UPDATE=0
  if [ "$EXIST_KIND" = "docker" ]; then
    if [ "$DOCKER_STATE" = "ready" ]; then
      _dvs_cid=""
      if [ -n "$EXIST_FILE" ]; then _dvs_cid="$(exist_compose ps -a -q rustdesk-console 2>/dev/null | sed -n '1p' || true)"
      else _dvs_cid="$(docker ps -a --filter 'label=com.docker.compose.service=rustdesk-console' -q 2>/dev/null | sed -n '1p' || true)"
      fi
      if [ -n "$_dvs_cid" ]; then
        EXIST_VER="$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$_dvs_cid" 2>/dev/null | sed -n '1p' || true)"
      fi
    fi
    EXIST_VER="${EXIST_VER#v}"; if [ "$EXIST_VER" = "unknown" ] || [ "$EXIST_VER" = "<no value>" ]; then EXIST_VER=""; fi
    if [ -z "$EXIST_VER" ] && [ "$EXIST_RUNNING" -gt 0 ]; then EXIST_VER="$(probe_local_version "$EXIST_PORT" "$EXIST_HOST")"; fi
  elif [ "$EXIST_KIND" = "systemd" ]; then
    if [ -r /etc/rustdesk-console/installation.json ]; then
      if command -v python3 >/dev/null 2>&1; then
        EXIST_VER="$(python3 -c 'import json; d=json.load(open("/etc/rustdesk-console/installation.json")); print(d.get("current",{}).get("backend",{}).get("version",""))' 2>/dev/null || true)"
      else
        EXIST_VER="$(tr -d '\r\n' < /etc/rustdesk-console/installation.json | sed -n 's/.*"backend"[^{]*{[^}]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' || true)"
      fi
    fi
    EXIST_VER="${EXIST_VER#v}"; if [ "$EXIST_VER" = "unknown" ]; then EXIST_VER=""; fi
    if [ -z "$EXIST_VER" ] && [ "$EXIST_RUNNING" -gt 0 ]; then EXIST_VER="$(probe_local_version 21114)"; fi
  fi
  if [ "$EXIST_KIND" = "docker" ] || [ "$EXIST_KIND" = "systemd" ]; then
    if [ -z "$LATEST_VER" ] || [ "${1:-0}" = "1" ]; then fetch_latest_version; fi
    if [ -n "$EXIST_VER" ] && [ -n "$LATEST_VER" ]; then
      if semver_lt "$EXIST_VER" "$LATEST_VER"; then EXIST_UPDATE=1
      elif printf '%s\n' "$EXIST_VER" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then EXIST_UPDATE=2
      fi
    fi
  fi
}

detect_docker_state() {
  HAS_HBB_CONFLICT=0
  if command -v docker >/dev/null 2>&1; then
    HAS_DOCKER=1
    if [ "$DRY_RUN" = 1 ]; then DOCKER_STATE="ready"
    elif docker info >/dev/null 2>&1; then
      if docker compose version >/dev/null 2>&1; then
        DOCKER_STATE="ready"
        _dds_names="$(docker ps -a --format '{{.Names}}' 2>/dev/null || true)"
        if printf '%s\n' "$_dds_names" | grep -Fxq 'hbbs' || printf '%s\n' "$_dds_names" | grep -Fxq 'hbbr'; then HAS_HBB_CONFLICT=1; fi
      else DOCKER_STATE="no_compose"
      fi
    else DOCKER_STATE="daemon"
    fi
  else HAS_DOCKER=0; DOCKER_STATE="missing"
  fi
}

detect_firewall() {
  FW_NAME=""
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi 'status: active'; then FW_NAME="ufw"
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then FW_NAME="firewalld"
  fi
}

systemd_existing_path() {
  for _sep_p in /etc/rustdesk-console/installation.json /etc/rustdesk-console/backend.env \
    /etc/rustdesk-console/web.env /etc/rustdesk-console/updater.env \
    /opt/rustdesk-console/current-backend /opt/rustdesk-console/current-web /opt/rustdesk-console/current-updater \
    /usr/local/sbin/rustdesk-console-recover \
    /etc/systemd/system/rustdesk-console-backend.service /etc/systemd/system/rustdesk-console-web.service \
    /etc/systemd/system/rustdesk-console-updater.service /etc/systemd/system/rustdesk-console-update-job@.service; do
    if [ -e "$_sep_p" ] || [ -L "$_sep_p" ]; then printf '%s' "$_sep_p"; return 0; fi
  done
  return 1
}

find_compose_file() {
  for _fcf_n in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do
    if [ -f "$1/$_fcf_n" ]; then printf '%s' "$1/$_fcf_n"; return 0; fi
  done
  return 1
}

unset_compose_env() {
  unset HTTPS_PROXY https_proxy HTTP_PROXY http_proxy NO_PROXY no_proxy \
    GITHUB_TOKEN JWT_SECRET COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_FILE \
    CONSOLE_IMAGE_REGISTRY RUSTDESK_RELAY_ADDRESS SERVER_MANAGEMENT_TOKEN \
    DB_TYPE DB_HOST DB_PORT DB_USERNAME DB_PASSWORD DB_DATABASE \
    DB_MIGRATE_ON_START DB_LOG DB_SLOW_QUERY_MS LOG_LEVEL TRUSTED_PROXY \
    SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA SYSTEM_UPDATE_BACKUP_RETENTION
}

exist_compose() {
  (
    cd "$EXIST_DIR" || exit 1
    unset_compose_env
    if [ -n "$EXIST_FILES" ]; then
      _ec_rest="$EXIST_FILES"
      while [ -n "$_ec_rest" ]; do
        _ec_one="${_ec_rest##*,}"
        if [ "$_ec_one" = "$_ec_rest" ]; then _ec_rest=""; else _ec_rest="${_ec_rest%,*}"; fi
        if [ -n "$_ec_one" ]; then set -- -f "$_ec_one" "$@"; fi
      done
    fi
    if [ -n "$EXIST_PROJECT" ]; then set -- -p "$EXIST_PROJECT" "$@"; fi
    exec docker compose "$@"
  )
}

is_docker_install_dir() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ ! -e "$1/.git" ] || return 1
  if _idi_cf="$(find_compose_file "$1")"; then
    grep -q 'rustdesk-console' "$_idi_cf" 2>/dev/null; return $?
  fi
  if [ -f "$1/.env" ] && grep -Eq '^(# Generated by RustDesk Console installer|[[:space:]]*(CONSOLE_IMAGE_REGISTRY|RUSTDESK_RELAY_ADDRESS|SERVER_MANAGEMENT_TOKEN|SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA)=)' "$1/.env" 2>/dev/null; then
    return 0
  fi
  return 1
}

dir_has_extra_files() {
  for _dhe_p in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$_dhe_p" ] || [ -L "$_dhe_p" ] || continue
    case "$(basename -- "$_dhe_p")" in
      .env|.env.example|docker-compose.yml|docker-compose.yaml|compose.yml|compose.yaml|docker-compose.override.yml|docker-compose.override.yaml|compose.override.yml|compose.override.yaml|data) ;;
      *) return 0 ;;
    esac
  done
  return 1
}

exist_detect_web_endpoint() {
  _edw_ep="$(exist_compose port rustdesk-console-web 80 2>/dev/null | sed -n '1p' || true)"
  if [ -n "$_edw_ep" ]; then
    _edw_pt="${_edw_ep##*:}"; _edw_bh="${_edw_ep%:*}"
    if printf '%s\n' "$_edw_pt" | grep -Eq '^[1-9][0-9]{0,4}$' && [ "$_edw_pt" -le 65535 ]; then
      EXIST_PORT="$_edw_pt"
      case "$_edw_bh" in ""|0.0.0.0|::|\[::\]) EXIST_HOST="127.0.0.1" ;; \[*\]) EXIST_HOST="$_edw_bh" ;; *:*) EXIST_HOST="[$_edw_bh]" ;; *) EXIST_HOST="$_edw_bh" ;; esac
    fi
  fi
}

scan_docker_console_stacks() {
  _sdcs_target="${1:-}"
  _sdcs_fmt='{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.config_files"}}|{{.Label "com.docker.compose.project"}}'
  _sdcs_rows="$(docker ps -a --filter 'label=com.docker.compose.service=rustdesk-console' --format "$_sdcs_fmt" 2>/dev/null || true)"
  while IFS='|' read -r _sdcs_wd _sdcs_cf _sdcs_pr; do
    if [ -n "$_sdcs_wd" ] && [ -d "$_sdcs_wd" ] && [ ! -L "$_sdcs_wd" ]; then
      _sdcs_real="$(CDPATH='' cd -- "$_sdcs_wd" 2>/dev/null && pwd -P || true)"
      if [ -n "$_sdcs_real" ] && { [ -z "$_sdcs_target" ] || [ "$_sdcs_real" = "$_sdcs_target" ]; }; then
        STACK_WD="$_sdcs_real"; STACK_CF="$_sdcs_cf"; STACK_PR="$_sdcs_pr"; return 0
      fi
    fi
  done <<EOF
$_sdcs_rows
EOF
  _sdcs_rows="$(docker ps -a --format "{{.Image}}|$_sdcs_fmt" 2>/dev/null || true)"
  while IFS='|' read -r _sdcs_img _sdcs_wd _sdcs_cf _sdcs_pr; do
    case "$_sdcs_img" in
      *databk/rustdesk-console|*databk/rustdesk-console:*|*databk/rustdesk-console@*)
        if [ -n "$_sdcs_wd" ] && [ -d "$_sdcs_wd" ] && [ ! -L "$_sdcs_wd" ]; then
          _sdcs_real="$(CDPATH='' cd -- "$_sdcs_wd" 2>/dev/null && pwd -P || true)"
          if [ -n "$_sdcs_real" ] && { [ -z "$_sdcs_target" ] || [ "$_sdcs_real" = "$_sdcs_target" ]; }; then
            STACK_WD="$_sdcs_real"; STACK_CF="$_sdcs_cf"; STACK_PR="$_sdcs_pr"; return 0
          fi
        fi ;;
    esac
  done <<EOF
$_sdcs_rows
EOF
  return 1
}

classify_docker_dir() {
  EXIST_DIR="$(CDPATH='' cd -- "$1" && pwd -P)"
  EXIST_FILES="${2:-}"; EXIST_FILE=""; EXIST_PROJECT="${3:-}"; EXIST_RUNNING=0; EXIST_TOTAL=0
  EXIST_HOST="127.0.0.1"; EXIST_PORT="21114"; EXIST_REG=""; EXIST_PROFILES=""; EXIST_HAS_EXTRA=0
  if [ -z "$EXIST_FILES" ] && [ -z "$EXIST_PROJECT" ] && [ "$DOCKER_STATE" = "ready" ]; then
    if scan_docker_console_stacks "$EXIST_DIR"; then
      EXIST_FILES="$STACK_CF"; EXIST_PROJECT="$STACK_PR"
    fi
  fi
  if [ -n "$EXIST_FILES" ]; then
    _cdd_f1="${EXIST_FILES%%,*}"
    if [ -f "$_cdd_f1" ]; then EXIST_FILE="$_cdd_f1"; else EXIST_FILES=""; fi
  fi
  if [ -z "$EXIST_FILE" ]; then EXIST_FILE="$(find_compose_file "$EXIST_DIR" || true)"; fi
  if [ "$DOCKER_STATE" = "ready" ] && [ -n "$EXIST_FILE" ]; then
    EXIST_TOTAL="$(count_lines "$(exist_compose ps -a -q 2>/dev/null || true)")"
    EXIST_RUNNING="$(count_lines "$(exist_compose ps --status running -q 2>/dev/null || true)")"
    if [ "$EXIST_RUNNING" -gt 0 ]; then exist_detect_web_endpoint; fi
  fi
  _cdd_db=""
  if [ -f "$EXIST_DIR/.env" ]; then
    EXIST_REG="$(read_env_safe_key "$EXIST_DIR/.env" CONSOLE_IMAGE_REGISTRY)"
    EXIST_PROFILES="$(read_env_safe_key "$EXIST_DIR/.env" COMPOSE_PROFILES)"
    _cdd_db="$(read_env_safe_key "$EXIST_DIR/.env" DB_TYPE | tr '[:upper:]' '[:lower:]')"
  fi
  _cdd_data=0; if [ -d "$EXIST_DIR/data" ] && [ -n "$(ls -A "$EXIST_DIR/data" 2>/dev/null || true)" ]; then _cdd_data=1; fi
  if dir_has_extra_files "$EXIST_DIR"; then EXIST_HAS_EXTRA=1; fi
  if { [ "$DOCKER_STATE" = "ready" ] || [ "$DOCKER_STATE" = "missing" ]; } && [ "$EXIST_TOTAL" -eq 0 ] && [ "$_cdd_data" = 0 ] && [ "$EXIST_HAS_EXTRA" = 0 ] && { [ -z "$_cdd_db" ] || [ "$_cdd_db" = "sqlite" ]; }; then
    EXIST_KIND="docker_incomplete"
  else EXIST_KIND="docker"
  fi
}

detect_docker_container_stack() {
  if scan_docker_console_stacks ""; then
    classify_docker_dir "$STACK_WD" "$STACK_CF" "$STACK_PR"; return 0
  fi
  return 1
}

detect_existing_install() {
  EXIST_KIND=""; EXIST_DIR=""; EXIST_FILE=""; EXIST_FILES=""; EXIST_PROJECT=""; EXIST_RUNNING=0; EXIST_TOTAL=0; EXIST_HAS_EXTRA=0
  if [ "$DIR_SET" = 1 ]; then
    if is_docker_install_dir "$INSTALL_DIR"; then classify_docker_dir "$INSTALL_DIR"; fi
    return 0
  fi
  if [ "$OS_NAME" = "linux" ] && systemd_existing_path >/dev/null 2>&1; then
    EXIST_KIND="systemd"; EXIST_DIR="/opt/rustdesk-console"
    if [ "$HAS_SYSTEMD" = 1 ]; then
      for _dei_u in rustdesk-console-backend rustdesk-console-web rustdesk-console-updater; do
        if [ -e "/etc/systemd/system/${_dei_u}.service" ]; then
          EXIST_TOTAL=$((EXIST_TOTAL + 1))
          if systemctl is-active --quiet "${_dei_u}.service" 2>/dev/null; then EXIST_RUNNING=$((EXIST_RUNNING + 1)); fi
        fi
      done
    fi
    return 0
  fi
  if is_docker_install_dir "$INSTALL_DIR"; then classify_docker_dir "$INSTALL_DIR"; return 0; fi
  if [ "$DOCKER_STATE" = "ready" ] && detect_docker_container_stack; then return 0; fi
  if [ ! -e "$PWD/.git" ] && _dei_cf="$(find_compose_file "$PWD")" && [ -f "$PWD/.env" ] && grep -q 'rustdesk-console' "$_dei_cf" 2>/dev/null; then
    classify_docker_dir "$PWD"; return 0
  fi
}

detect_local_ip() {
  _dli_ip=""; HOST_IP_PRIVATE=0
  if command -v ip >/dev/null 2>&1; then
    _dli_out="$(ip route get 1.1.1.1 2>/dev/null | sed -n 's/.*src \([0-9][0-9.]*\).*/\1/p' || true)"
    _dli_nl='
'
    _dli_ip="${_dli_out%%"$_dli_nl"*}"
  fi
  if [ -z "$_dli_ip" ] && command -v hostname >/dev/null 2>&1; then
    for _dli_cand in $(hostname -I 2>/dev/null || true); do
      if validate_ipv4_addr "$_dli_cand"; then _dli_ip="$_dli_cand"; break; fi
    done
  fi
  if [ -z "$_dli_ip" ] && [ "$OS_NAME" = "macos" ] && command -v ipconfig >/dev/null 2>&1; then
    _dli_ip="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
  fi
  if ! validate_ipv4_addr "$_dli_ip"; then _dli_ip=""; fi
  case "$_dli_ip" in ""|127.*|0.*) HOST_IP="" ;; *) HOST_IP="$_dli_ip"; if is_private_ipv4 "$HOST_IP"; then HOST_IP_PRIVATE=1; fi ;; esac
}

detect_platform() {
  _dp_os="$(uname -s 2>/dev/null || printf 'unknown')"
  case "$_dp_os" in
    Linux) OS_NAME="linux" ;; Darwin) OS_NAME="macos" ;;
    *) die "Unsupported operating system: $_dp_os. Supported hosts: Linux (Docker Compose or systemd) and macOS (Docker)." ;;
  esac
  if [ "$OS_NAME" = "linux" ]; then
    if [ -f /etc/openwrt_release ] || { [ -f /etc/os-release ] && grep -Eq '^ID="?openwrt"?' /etc/os-release; }; then
      [ "$MODE" = "docker" ] || die "OpenWrt detected. OpenWrt 25.12+ uses native APK packages matched to /etc/apk/arch. See: https://github.com/$REPO/blob/main/openwrt/README.md (pass --mode docker to explicitly target Docker Compose)."
    fi
  fi
  _dp_raw_arch="$(uname -m 2>/dev/null || printf 'unknown')"
  case "$_dp_raw_arch" in
    x86_64|amd64) HOST_ARCH="x64"; DOCKER_ARCH="amd64" ;;
    aarch64|arm64) HOST_ARCH="arm64"; DOCKER_ARCH="arm64" ;;
    *) die "Unsupported CPU architecture: $_dp_raw_arch. Supported architectures: x86_64 (amd64) and aarch64 (arm64)." ;;
  esac
  if [ "$OS_NAME" = "linux" ]; then
    [ "$(detect_bitness_linux)" != "32" ] || die "Detected 32-bit userland on a 64-bit kernel ($_dp_raw_arch). RustDesk Console requires a 64-bit (amd64/arm64) userland."
    HOST_LIBC="$(detect_libc_linux)"
    if command -v apt-get >/dev/null 2>&1; then PKG_MANAGER="apt-get"
    elif command -v dnf >/dev/null 2>&1; then PKG_MANAGER="dnf"
    elif command -v apk >/dev/null 2>&1; then PKG_MANAGER="apk"
    fi
    if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then HAS_SYSTEMD=1; fi
  fi
  detect_docker_state
  if [ "$DIR_SET" != 1 ]; then
    if [ "$OS_NAME" = "macos" ] && [ -n "${HOME:-}" ]; then INSTALL_DIR="$HOME/rustdesk-console"; else INSTALL_DIR="$DEFAULT_LINUX_DIR"; fi
    validate_install_dir "$INSTALL_DIR"
  fi
  detect_local_ip; detect_firewall; detect_proxy_suggest
  WB_PORT_CHK=""; WB_PORT_USED=0
}

has_tty() { { [ -t 0 ] && [ -t 1 ]; } || ( : </dev/tty >/dev/tty ) 2>/dev/null; }

# --- Terminal UI Engine (CCometixLine-inspired Workbench) ---

init_ui() {
  USE_COLOR=0; USE_UTF8=0
  if [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != "dumb" ] && [ "${CI:-}" != "true" ]; then
    if [ "$INTERACTIVE" = 1 ] || [ -t 1 ]; then USE_COLOR=1; fi
  fi
  if [ "$USE_COLOR" = 1 ]; then
    _iu_e="$(printf '\033')"
    C_RST="${_iu_e}[0m"
    case "${TERM:-}:${COLORTERM:-}" in
      *256color*|xterm*|screen*|tmux*|rxvt*|alacritty*|kitty*|wezterm*|foot*|*:?*)
        C_HERO="${_iu_e}[38;5;39m"; C_BDR="${_iu_e}[38;5;67m"; C_PRI="${_iu_e}[38;5;75m"
        C_CYAN="${_iu_e}[38;5;51m"; C_BLUE="${_iu_e}[38;5;33m"; C_SOFT="${_iu_e}[38;5;153m"
        C_OK="${_iu_e}[38;5;49m"; C_WARN="${_iu_e}[38;5;221m"; C_ERR="${_iu_e}[38;5;203m"
        C_MUTED="${_iu_e}[38;5;245m"; C_WHITE="${_iu_e}[1;97m"
        C_TAB="${_iu_e}[48;5;39m${_iu_e}[38;5;16m${_iu_e}[1m"
        C_PILL="${_iu_e}[48;5;24m${_iu_e}[1;97m"; C_CTA="${_iu_e}[48;5;29m${_iu_e}[1;97m"
        C_EDIT="${_iu_e}[48;5;237m${_iu_e}[1;97m"; C_ERRBG="${_iu_e}[48;5;52m${_iu_e}[1;97m"
        C_KEY="${_iu_e}[48;5;236m${_iu_e}[38;5;117m"
        C_CH_B="${_iu_e}[48;5;24m${_iu_e}[1;97m"; C_CH_S="${_iu_e}[48;5;237m${_iu_e}[38;5;153m"
        C_CH_T="${_iu_e}[48;5;23m${_iu_e}[38;5;87m"; C_CH_G="${_iu_e}[48;5;22m${_iu_e}[38;5;120m"
        C_CH_V="${_iu_e}[48;5;54m${_iu_e}[38;5;183m" ;;
      *)
        C_HERO="${_iu_e}[36m"; C_BDR="${_iu_e}[34m"; C_PRI="${_iu_e}[36m"
        C_CYAN="${_iu_e}[1;36m"; C_BLUE="${_iu_e}[34m"; C_SOFT="${_iu_e}[37m"
        C_OK="${_iu_e}[32m"; C_WARN="${_iu_e}[33m"; C_ERR="${_iu_e}[31m"
        C_MUTED="${_iu_e}[2m"; C_WHITE="${_iu_e}[1;37m"
        C_TAB="${_iu_e}[7;1m"; C_PILL="${_iu_e}[7;1m"; C_CTA="${_iu_e}[42;1;37m"
        C_EDIT="${_iu_e}[4m${_iu_e}[1m"; C_ERRBG="${_iu_e}[41;1;37m"
        C_KEY="${_iu_e}[1;36m"; C_CH_B="${_iu_e}[44;1;37m"; C_CH_S="${_iu_e}[36m"
        C_CH_T="${_iu_e}[36m"; C_CH_G="${_iu_e}[32m"; C_CH_V="${_iu_e}[35m" ;;
    esac
  fi
  _iu_loc="${LC_ALL:-${LC_CTYPE:-${LANG:-}}}"
  if [ "${ASCII_UI:-0}" != "1" ] && [ "${TERM:-}" != "dumb" ]; then
    case "$_iu_loc" in *[Uu][Tt][Ff]*8*|""|C|POSIX) USE_UTF8=1 ;; esac
  fi
  if [ "$USE_UTF8" = 1 ]; then
    G_TL="╭"; G_TR="╮"; G_BL="╰"; G_BR="╯"; G_ML="├"; G_MR="┤"; G_VL="│"; G_HL="─"; G_DIAM="◈"; G_ON="●"; G_OFF="○"
    G_PTR="▸"; G_OK="✓"; G_ERR="✗"; G_WARN="!"; G_BAR_F="█"; G_BAR_E="░"; G_PLAY="▶"
    G_LT="◂"; G_RT="▸"; G_STAR="✦"; G_CUR="┃"
  fi
  UI_RULE_W=72; UI_RULE="$(repeat_glyph "$G_HL" 72)"
}

repeat_glyph() {
  _rg_out=""; _rg_n="$2"
  while [ "$_rg_n" -gt 0 ]; do _rg_out="${_rg_out}$1"; _rg_n=$((_rg_n - 1)); done
  printf '%s' "$_rg_out"
}

tui_measure_size() {
  _tms_sz="$(stty size <&4 2>/dev/null || true)"
  _tms_r="${_tms_sz%% *}"; _tms_c="${_tms_sz#* }"
  if printf '%s\n' "$_tms_r" | grep -Eq '^[1-9][0-9]*$'; then TUI_ROWS="$_tms_r"; else TUI_ROWS=30; fi
  if printf '%s\n' "$_tms_c" | grep -Eq '^[1-9][0-9]*$'; then TUI_COLS="$_tms_c"; else TUI_COLS=100; fi
  if [ "$TUI_ALT_ACTIVE" = 1 ] && [ "$TUI_COLS" -ge 98 ]; then TUI_SPLIT=1; UI_RULE_W=92; UI_RIGHT_W=47
  elif [ "$TUI_ALT_ACTIVE" = 1 ] && [ "$TUI_COLS" -ge 92 ]; then TUI_SPLIT=1; UI_RULE_W=87; UI_RIGHT_W=42
  elif [ "$TUI_COLS" -ge 80 ]; then TUI_SPLIT=0; UI_RULE_W=74; UI_RIGHT_W=0
  else TUI_SPLIT=0; UI_RULE_W=68; UI_RIGHT_W=0
  fi
  UI_RCOL=$((4 + UI_RULE_W))
  UI_RULE="$(repeat_glyph "$G_HL" "$UI_RULE_W")"
}

tui_rb() {
  if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '%s\033[%dG%s%s%s%s\n' "$C_EL" "$UI_RCOL" "$1" "$G_VL" "$C_RST" "$C_EL"; else printf '%s\n' "$C_EL"; fi
}
tui_rule_line() {
  if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '  %s%s%s%s%s%s\n' "$1" "$2" "$UI_RULE" "$3" "$C_RST" "$C_EL"; else printf '  %s%s%s%s%s\n' "$1" "$2" "$UI_RULE" "$C_RST" "$C_EL"; fi
}

tui_enter() {
  if ( : >/dev/tty ) 2>/dev/null && ( : </dev/tty ) 2>/dev/null; then exec 3>/dev/tty 4</dev/tty
  else exec 3>&2 4<&0
  fi
  TUI_ACTIVE=1
  TUI_SAVED_TTY="$(stty -g <&4 2>/dev/null || true)"
  if [ "${TERM:-}" != "dumb" ] && [ -n "$TUI_SAVED_TTY" ] && command -v dd >/dev/null 2>&1 && command -v od >/dev/null 2>&1; then
    TUI_RAW_READY=1
    stty -icanon -echo min 1 time 0 <&4 2>/dev/null || true
    if [ "$USE_COLOR" = 1 ]; then
      _te_e="$(printf '\033')"; C_EL="${_te_e}[K"; C_ED="${_te_e}[J"
      printf '\033[?1049h\033[?25l' >&3; TUI_ALT_ACTIVE=1
    fi
    tui_measure_size
  fi
}

tui_flush() {
  if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '\033[?2026h%s\033[?2026l' "$1" >&3
  else printf '%s' "$1" >&3
  fi
}

tui_read_key() {
  TUI_KEY="OTHER"
  _trk_b1="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tx1 | tr -d ' \t\r\n' || true)"
  case "$_trk_b1" in
    "") TUI_KEY="EOF" ;; 09) TUI_KEY="TAB" ;; 0a|0d) TUI_KEY="ENTER" ;; 20) TUI_KEY="SPACE" ;;
    1b)
      stty -icanon -echo min 0 time 1 <&4 2>/dev/null || true
      _trk_b2="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tx1 | tr -d ' \t\r\n' || true)"
      if [ "$_trk_b2" = "5b" ] || [ "$_trk_b2" = "4f" ]; then
        _trk_b3="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tx1 | tr -d ' \t\r\n' || true)"
        case "$_trk_b3" in 41) TUI_KEY="UP" ;; 42) TUI_KEY="DOWN" ;; 43) TUI_KEY="RIGHT" ;; 44) TUI_KEY="LEFT" ;; esac
      else TUI_KEY="ESC"
      fi
      stty -icanon -echo min 1 time 0 <&4 2>/dev/null || true ;;
    6b|4b) TUI_KEY="UP" ;; 6a|4a) TUI_KEY="DOWN" ;; 68|48) TUI_KEY="LEFT" ;; 6c|4c) TUI_KEY="LANG" ;;
    62|42) TUI_KEY="BACK" ;; 71|51) TUI_KEY="QUIT" ;; 69|49) TUI_KEY="INSTALL" ;; 72|52) TUI_KEY="REFRESH" ;;
    31) TUI_KEY="1" ;; 32) TUI_KEY="2" ;; 33) TUI_KEY="3" ;; 34) TUI_KEY="4" ;; 35) TUI_KEY="5" ;;
    36) TUI_KEY="6" ;; 37) TUI_KEY="7" ;; 38) TUI_KEY="8" ;; 39) TUI_KEY="9" ;;
  esac
}

mask_dots() {
  _md_n="${#1}"; _md_out=""
  while [ "$_md_n" -gt 0 ]; do _md_out="${_md_out}${G_ON}"; _md_n=$((_md_n - 1)); done
  printf '%s' "$_md_out"
}

tui_kv_line() {
  if [ "$UI_LANG" = "zh" ]; then
    printf '  %s%s%s  %s%s%s    %s%s%s%s\n' "$1" "$G_VL" "$C_RST" "$C_MUTED" "$2" "$C_RST" "$4" "$5" "$C_RST" "$C_EL"
  else
    printf '  %s%s%s  %s%-12s%s %s%s%s%s\n' "$1" "$G_VL" "$C_RST" "$C_MUTED" "$3" "$C_RST" "$4" "$5" "$C_RST" "$C_EL"
  fi
}

tui_keycap() { printf '%s %s %s %s%s%s' "$C_KEY" "$1" "$C_RST" "$C_MUTED" "$2" "$C_RST"; }

tui_topbar() {
  _tb_tab="$1"; _tb_cmp="${2:-0}"
  if [ "$OS_NAME" = "macos" ]; then _tb_host="macOS · $HOST_ARCH"; else _tb_host="Linux · $HOST_ARCH ($HOST_LIBC)"; fi
  case "$DOCKER_STATE" in
    ready) _tb_dk="${C_OK}${G_ON}${C_RST} Docker ${C_OK}$(L "已就绪" "Ready")${C_RST}" ;;
    daemon) _tb_dk="${C_WARN}${G_ON}${C_RST} Docker ${C_WARN}$(L "未启动" "Stopped")${C_RST}" ;;
    no_compose) _tb_dk="${C_WARN}${G_ON}${C_RST} Docker ${C_WARN}$(L "缺Compose" "NoCompose")${C_RST}" ;;
    *) _tb_dk="${C_WARN}${G_ON}${C_RST} Docker ${C_WARN}$(L "未安装" "Missing")${C_RST}" ;;
  esac
  if [ "$HAS_SYSTEMD" = 1 ]; then _tb_sd="${C_OK}${G_ON}${C_RST} systemd ${C_OK}$(L "可用" "Ready")${C_RST}"; else _tb_sd="${C_MUTED}${G_OFF}${C_RST} systemd ${C_MUTED}$(L "不可用" "N/A")${C_RST}"; fi
  _tb_act_lbl="$(L "配置" "Setup")"; if [ "$_tb_tab" = "manage" ] || { [ "$_tb_tab" = "lang" ] && [ -n "$EXIST_KIND" ] && [ "$EXIST_SKIP" != 1 ]; }; then _tb_act_lbl="$(L "管理" "Manage")"; fi
  if [ "$_tb_tab" = "lang" ]; then _tb_nav="${C_TAB} $(L "语言" "Language") ${C_RST}  ${C_MUTED}${_tb_act_lbl}${C_RST}"
  else _tb_nav="${C_MUTED}$(L "语言" "Language")${C_RST}  ${C_TAB} ${G_DIAM} ${_tb_act_lbl} ${C_RST}"
  fi
  if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '\033[H'; else printf '\n'; fi
  tui_rule_line "$C_HERO" "$G_TL" "$G_TR"
  if [ "$_tb_cmp" = 1 ]; then
    printf '  %s%s%s  %s%s RUSTDESK CONSOLE%s  %s %s %s %s  %s%s%s %s%s%s  %s' \
      "$C_HERO" "$G_VL" "$C_RST" "$C_CYAN" "$G_STAR" "$C_RST" "$C_TAB" "$G_DIAM" "$_tb_act_lbl" "$C_RST" \
      "$C_CYAN" "$G_ON" "$C_RST" "$C_WHITE" "$_tb_host" "$C_RST" "$_tb_dk"; tui_rb "$C_HERO"
    tui_rule_line "$C_HERO" "$G_BL" "$G_BR"
    return 0
  fi
  if [ "$USE_UTF8" = 1 ]; then
    printf '  %s%s%s  %s█▀▀█ █  █ █▀▀ ▀▀█▀▀ █▀▀▄ █▀▀ █▀▀ █ █%s   %s╔═╗┌─┐┌┐┌┌─┐┌─┐┬  ┌─┐%s' "$C_HERO" "$G_VL" "$C_RST" "$C_CYAN" "$C_RST" "$C_WHITE" "$C_RST"; tui_rb "$C_HERO"
    printf '  %s%s%s  %s█▄▄▀ █  █ ▀▀█   █   █  █ █▀▀ ▀▀█ █▀▄%s   %s║  │ ││││└─┐│ ││  ├┤ %s' "$C_HERO" "$G_VL" "$C_RST" "$C_HERO" "$C_RST" "$C_SOFT" "$C_RST"; tui_rb "$C_HERO"
    printf '  %s%s%s  %s▀  ▀  ▀▀  ▀▀▀   ▀   ▀▀▀  ▀▀▀ ▀▀▀ ▀ ▀%s   %s╚═╝└─┘┘└┘└─┘└─┘┴─┘└─┘%s' "$C_HERO" "$G_VL" "$C_RST" "$C_BLUE" "$C_RST" "$C_PRI" "$C_RST"; tui_rb "$C_HERO"
  else
    printf '  %s%s%s  %sRUSTDESK CONSOLE%s' "$C_HERO" "$G_VL" "$C_RST" "$C_WHITE" "$C_RST"; tui_rb "$C_HERO"
  fi
  printf '  %s%s%s  %s%s %s%s    %s    %s%s%s' \
    "$C_HERO" "$G_VL" "$C_RST" "$C_SOFT" "$G_STAR" "$(L "一键部署向导" "One-Click Installer")" "$C_RST" "$_tb_nav" "$C_MUTED" "github.com/$REPO" "$C_RST"; tui_rb "$C_HERO"
  tui_rule_line "$C_HERO" "$G_ML" "$G_MR"
  printf '  %s%s%s  %s%s%s %s%s%s    %s    %s' \
    "$C_HERO" "$G_VL" "$C_RST" "$C_CYAN" "$G_ON" "$C_RST" "$C_WHITE" "$_tb_host" "$C_RST" "$_tb_dk" "$_tb_sd"; tui_rb "$C_HERO"
  tui_rule_line "$C_HERO" "$G_BL" "$G_BR"
}

tui_panel_top() {
  _tpt_n=$((UI_RULE_W - 5 - $3)); if [ "$_tpt_n" -lt 4 ]; then _tpt_n=4; fi
  _tpt_r=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then _tpt_r="$G_TR"; fi
  printf '  %s%s%s %s%s%s %s%s%s %s%s%s%s%s\n' \
    "$C_BDR" "$G_TL" "$G_HL" "$C_CYAN" "$1" "$C_RST" "$C_WHITE" "$2" "$C_RST" "$C_BDR" "$(repeat_glyph "$G_HL" "$_tpt_n")" "$_tpt_r" "$C_RST" "$C_EL"
}

tui_split_top() {
  _tst_tr=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then _tst_tr="$G_TR"; fi
  printf '  %s%s%s %s%s%s %s%s%s %s%s%s  %s%s %s%s%s %s%s%s %s%s%s%s%s\n' \
    "$C_BDR" "$G_TL" "$G_HL" "$C_CYAN" "$G_DIAM" "$C_RST" "$C_WHITE" "$1" "$C_RST" \
    "$C_BDR" "$(repeat_glyph "$G_HL" $((36 - $2)))" "$G_TR" \
    "$G_TL" "$G_HL" "$C_CYAN" "$G_STAR" "$C_RST" "$C_WHITE" "$3" "$C_RST" \
    "$C_BDR" "$(repeat_glyph "$G_HL" $((UI_RIGHT_W - 5 - $4)))" "$_tst_tr" "$C_RST" "$C_EL"
}

tui_split_bot() {
  _tsb_br=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then _tsb_br="$G_BR"; fi
  printf '  %s%s%s%s  %s%s%s%s%s\n' \
    "$C_BDR" "$G_BL" "$(repeat_glyph "$G_HL" 41)" "$G_BR" "$G_BL" "$(repeat_glyph "$G_HL" "$UI_RIGHT_W")" "$_tsb_br" "$C_RST" "$C_EL"
}

tui_select() {
  _ts_mode="$1"; _ts_title="$2"; _ts_tw="$3"; _ts_cur="$4"; _ts_back="$5"; _ts_err="$6"
  shift 6; _ts_cnt="$#"
  if [ "$_ts_cur" -lt 1 ] || [ "$_ts_cur" -gt "$_ts_cnt" ]; then _ts_cur=1; fi

  if [ "$TUI_RAW_READY" != 1 ]; then
    while :; do
      { tui_topbar "$_ts_mode" 0; printf '\n'; tui_panel_top "$G_DIAM" "$_ts_title" "$_ts_tw"; } >&3
      if [ -n "$_ts_err" ]; then printf '  %s%s%s  %s %s %s %s\n' "$C_BDR" "$G_VL" "$C_RST" "$C_ERR" "$G_ERR" "$_ts_err" "$C_RST" >&3; fi
      _ts_i=0
      for _ts_it in "$@"; do
        _ts_i=$((_ts_i + 1))
        printf '  %s%s%s  %s%d)%s %s\n' "$C_BDR" "$G_VL" "$C_RST" "$C_PRI" "$_ts_i" "$C_RST" "$_ts_it" >&3
      done
      printf '  %s%s%s %s [%d]: ' "$C_BDR" "$G_BL" "$C_RST" "$(L "请输入编号" "Choice")" "$_ts_cur" >&3
      IFS= read -r _ts_ans <&4 || return 3
      _ts_ans="${_ts_ans:-$_ts_cur}"
      case "$_ts_ans" in b|B|:b) [ "$_ts_back" = 1 ] && return 2 ;; q|Q|:q) return 3 ;; esac
      if printf '%s\n' "$_ts_ans" | grep -Eq '^[1-9][0-9]*$' && [ "$_ts_ans" -le "$_ts_cnt" ]; then TUI_RESULT="$_ts_ans"; return 0; fi
      _ts_err="$(L "无效选项，请输入 1-${_ts_cnt}。" "Invalid choice (1-${_ts_cnt}).")"
    done
  fi

  while :; do
    tui_measure_size
    _ts_hdr="$_ts_title"; _ts_hw="$_ts_tw"
    if [ "$_ts_mode" = "lang" ]; then
      if [ "$_ts_cur" = 2 ]; then UI_LANG="zh"; _ts_hdr="选择语言"; _ts_hw=8
      else UI_LANG="en"; _ts_hdr="Select Language"; _ts_hw=15
      fi
    fi
    _ts_sp=0; if [ -n "$TS_HELP_FN" ]; then "$TS_HELP_FN" "$_ts_cur"; if [ "$TUI_SPLIT" = 1 ]; then _ts_sp=1; fi; fi
    _ts_body="$_ts_cnt"; if [ "$_ts_sp" = 1 ] && [ "$_ts_body" -lt 9 ]; then _ts_body=9; fi
    _ts_dh=0; if [ -n "$TS_DOCK_FN" ]; then _ts_dh=4; fi
    _ts_ft=8; if [ "$USE_UTF8" != 1 ]; then _ts_ft=6; fi
    if [ "$TUI_ROWS" -gt 0 ] && [ $((_ts_ft + 6 + _ts_body + _ts_dh)) -gt "$TUI_ROWS" ]; then _ts_cmp=1; _ts_gap=0
    else _ts_cmp=0; _ts_gap=1
    fi
    _ts_frame="$(
      tui_topbar "$_ts_mode" "$_ts_cmp"
      if [ "$_ts_gap" = 1 ]; then printf '%s\n' "$C_EL"; fi
      if [ "$_ts_sp" = 1 ]; then
        if [ "$UI_LANG" = "zh" ]; then tui_split_top "$_ts_hdr" "$_ts_hw" "操作说明" 8; else tui_split_top "$_ts_hdr" "$_ts_hw" "Details" 7; fi
        _ts_i=0
        for _ts_it in "$@"; do
          _ts_i=$((_ts_i + 1))
          if [ "$_ts_i" -eq "$_ts_cur" ]; then
            printf '  %s%s%s  %s%s %s%s %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$C_CYAN" "$G_PTR" "$G_ON" "$C_RST" "$C_PILL" "$_ts_it" "$C_RST"
          else
            printf '  %s%s%s    %s%s%s  %s%s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_MUTED" "$G_OFF" "$C_RST" "$C_SOFT" "$_ts_it" "$C_RST"
          fi
          printf '%s\033[45G%s%s  %s%s  %s' "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST" "$(wb_help_line "$_ts_i")"; tui_rb "$C_BDR"
        done
        while [ "$_ts_i" -lt "$_ts_body" ]; do
          _ts_i=$((_ts_i + 1))
          printf '  %s%s%s%s\033[45G%s%s  %s%s  %s' "$C_BDR" "$G_VL" "$C_RST" "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST" "$(wb_help_line "$_ts_i")"; tui_rb "$C_BDR"
        done
        tui_split_bot
      else
        tui_panel_top "$G_DIAM" "$_ts_hdr" "$_ts_hw"
        printf '  %s%s%s' "$C_BDR" "$G_VL" "$C_RST"; tui_rb "$C_BDR"
        if [ -n "$_ts_err" ]; then
          printf '  %s%s%s   %s %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$C_ERRBG" "$G_ERR" "$_ts_err" "$C_RST"; tui_rb "$C_BDR"
          printf '  %s%s%s' "$C_BDR" "$G_VL" "$C_RST"; tui_rb "$C_BDR"
        fi
        _ts_i=0
        for _ts_it in "$@"; do
          _ts_i=$((_ts_i + 1))
          if [ "$_ts_i" -eq "$_ts_cur" ]; then
            printf '  %s%s%s   %s%s %s%s  %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$C_CYAN" "$G_PTR" "$G_ON" "$C_RST" "$C_PILL" "$_ts_it" "$C_RST"; tui_rb "$C_BDR"
          else
            printf '  %s%s%s     %s%s%s   %s%s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_MUTED" "$G_OFF" "$C_RST" "$C_SOFT" "$_ts_it" "$C_RST"; tui_rb "$C_BDR"
          fi
        done
        printf '  %s%s%s' "$C_BDR" "$G_VL" "$C_RST"; tui_rb "$C_BDR"
        tui_rule_line "$C_BDR" "$G_BL" "$G_BR"
      fi
      if [ -n "$TS_DOCK_FN" ]; then "$TS_DOCK_FN"; fi
      if [ "$_ts_gap" = 1 ]; then printf '%s\n' "$C_EL"; fi
      printf '  '
      _ts_ks="  "; if [ "$_ts_mode" = "manage" ]; then _ts_ks=" "; fi
      tui_keycap "↑↓" "$(L "移动" "move")"; printf '%s' "$_ts_ks"
      tui_keycap "Enter" "$(L "确认" "confirm")"; printf '%s' "$_ts_ks"
      tui_keycap "1-${_ts_cnt}" "$(L "快选" "jump")"
      if [ "$_ts_mode" = "manage" ]; then
        printf '%s' "$_ts_ks"; tui_keycap "r" "$(L "刷新" "refresh")"
        printf '%s' "$_ts_ks"; tui_keycap "l" "$(L "语言" "lang")"
      fi
      if [ "$_ts_back" = 1 ]; then printf '%s' "$_ts_ks"; tui_keycap "b/Esc" "$(L "返回" "back")"; fi
      printf '%s' "$_ts_ks"; tui_keycap "q" "$(L "退出" "quit")"; printf '%s%s' "$C_EL" "$C_ED"
      if [ "$TUI_ALT_ACTIVE" != 1 ]; then printf '\n'; fi
    )"
    tui_flush "$_ts_frame"
    tui_read_key; _ts_err=""
    case "$TUI_KEY" in
      UP) if [ "$_ts_cur" -gt 1 ]; then _ts_cur=$((_ts_cur - 1)); else _ts_cur="$_ts_cnt"; fi ;;
      DOWN) if [ "$_ts_cur" -lt "$_ts_cnt" ]; then _ts_cur=$((_ts_cur + 1)); else _ts_cur=1; fi ;;
      ENTER) TUI_RESULT="$_ts_cur"; return 0 ;;
      LANG) if [ "$_ts_mode" = "manage" ]; then TUI_RESULT="$_ts_cur"; return 4; fi ;;
      REFRESH) if [ "$_ts_mode" = "manage" ]; then TUI_RESULT="$_ts_cur"; return 5; fi ;;
      BACK|ESC) if [ "$_ts_back" = 1 ]; then return 2; fi ;;
      QUIT|EOF) return 3 ;;
      [1-9]) if [ "$TUI_KEY" -le "$_ts_cnt" ]; then _ts_cur="$TUI_KEY"; fi ;;
    esac
  done
}

# Interactive-safe validator wrappers (isolated subshell)
val_interactive_dir() {
  validate_install_dir "$1"; check_fresh_docker_dir
  dir_writable "$INSTALL_DIR" || die "$(L "当前用户无权写入 $INSTALL_DIR，请改用 \$HOME 下目录或使用 sudo 运行。" "No write permission for $INSTALL_DIR; use a path under \$HOME or sudo.")"
}
val_interactive_relay() {
  [ -n "$1" ] || die "$(L "必须填写公网中继地址（例 relay.example.com:21117）" "Relay address is required (e.g. relay.example.com:21117)")"
  validate_relay_address "$1"
}
val_interactive_port() { validate_port "--db-port" "$1"; }
val_interactive_web_port() { validate_web_port "$1"; }
val_interactive_nonempty() { check_single_line "value" "$1"; [ -n "$1" ] || die "$(L "该项不能为空" "Value cannot be empty")"; }
val_interactive_proxy() { validate_proxy_url "$1"; }
val_interactive_tag() { validate_tag "tag" "$1"; }
val_interactive_config() { check_single_line "--config" "$1"; [ -z "$1" ] || [ -f "$1" ] || die "$(L "配置文件不存在：$1" "File not found: $1")"; }

wb_run_validator() {
  if _wrv_o="$(USE_COLOR=0 TUI_ACTIVE=0 TUI_ALT_ACTIVE=0 TUI_SAVED_TTY="" "$1" "$2" 2>&1)"; then WB_ERR=""; return 0; fi
  WB_ERR="$(printf '%s\n' "$_wrv_o" | sed 's/^\[ERROR\] //; s/^[[:space:]]*//')"
  [ -n "$WB_ERR" ] || WB_ERR="$(L "输入格式不正确" "Invalid value")"; return 1
}

wb_build_rows() {
  if [ "$MODE" = "systemd" ]; then
    WB_ROWS="mode backend_tag web_tag config_file install"
  else
    WB_ROWS="mode registry dir web_port server"
    if profiles_include "server"; then WB_ROWS="$WB_ROWS relay"; fi
    WB_ROWS="$WB_ROWS updater"
    if profiles_include "updater"; then WB_ROWS="$WB_ROWS proxy gh_token"; fi
    WB_ROWS="$WB_ROWS db"
    if [ "$DB_TYPE" != "sqlite" ]; then
      WB_ROWS="$WB_ROWS db_host db_port db_user db_name db_pass"
      if profiles_include "updater"; then WB_ROWS="$WB_ROWS db_excl"; fi
    fi
    WB_ROWS="$WB_ROWS startup install"
  fi
  case " $WB_ROWS " in *" $WB_SEL_ID "*) ;; *) WB_SEL_ID="mode" ;; esac
}

wb_move_sel() {
  _wms_dir="$1"; _wms_prev=""; _wms_first=""; _wms_next=""; _wms_found=0
  for _wms_r in $WB_ROWS; do
    if [ -z "$_wms_first" ]; then _wms_first="$_wms_r"; fi
    if [ "$_wms_found" = 1 ] && [ -z "$_wms_next" ]; then _wms_next="$_wms_r"; fi
    if [ "$_wms_r" = "$WB_SEL_ID" ]; then _wms_found=1; _wms_before="$_wms_prev"; fi
    _wms_prev="$_wms_r"
  done
  if [ "$_wms_dir" = "up" ]; then WB_SEL_ID="${_wms_before:-$_wms_prev}"
  else WB_SEL_ID="${_wms_next:-$_wms_first}"
  fi
}

wb_reg_label() {
  case "$REGISTRY" in
    "$ACR_REGISTRY") L "阿里云 ACR" "Alibaba ACR" ;;
    *) printf '%s' "$REGISTRY" ;;
  esac
}

wb_clip() {
  # Truncate ASCII display text cleanly to max length $2 (for compact split column)
  _wc_s="$1"; _wc_max="$2"
  if [ "${#_wc_s}" -le "$_wc_max" ]; then printf '%s' "$_wc_s"; return 0; fi
  _wc_keep=$((_wc_max - 1))
  _wc_out="$(printf '%s\n' "$_wc_s" | sed "s/^\\(.\\{${_wc_keep}\\}\\).*\$/\\1/")"
  if [ "$USE_UTF8" = 1 ]; then printf '%s…' "$_wc_out"; else printf '%s~' "$_wc_out"; fi
}

systemd_available() { [ "$OS_NAME" = "linux" ] && [ "$HAS_SYSTEMD" = 1 ] && [ "$(id -u)" = 0 ] && [ -n "$PKG_MANAGER" ]; }

wb_load_help() {
  H1=""; H2=""; H3=""; H4=""; H5=""; H6=""; H7=""; H8=""; H9=""
  if [ "$UI_LANG" = "zh" ]; then
    case "$1" in
      mode)
        H1="${C_CYAN}部署方式${C_RST}"; H2="选择服务的运行方式。"; H4="${C_OK}● Docker Compose（推荐）${C_RST}"; H5="  环境隔离、升级省心，支持配套服务端"; H6="  与网页一键更新，大多数人选这一项。"
        if systemd_available; then H7="${C_PRI}● Linux systemd${C_RST}"; H8="  不装 Docker，直接作为系统服务运行。"
        else
          H7="${C_MUTED}○ Linux systemd（本机不可用）${C_RST}"
          if [ "$OS_NAME" != "linux" ]; then H8="${C_WARN}  仅支持 Linux，当前已锁定 Docker。${C_RST}"; elif [ "$HAS_SYSTEMD" != 1 ]; then H8="${C_WARN}  未检测到 systemd，已锁定 Docker。${C_RST}"; elif [ "$(id -u)" != 0 ]; then H8="${C_WARN}  需 root/sudo 权限，已锁定 Docker。${C_RST}"; else H8="${C_WARN}  未找到 apt/dnf/apk，已锁定 Docker。${C_RST}"; fi
        fi ;;
      registry) H1="${C_CYAN}镜像仓库${C_RST}"; H2="选择镜像下载线路，内容完全一致。"; H4="${C_PRI}● docker.io${C_RST}   海外服务器默认"; H5="${C_PRI}● ghcr.io${C_RST}     GitHub 官方镜像"; H6="${C_OK}● 阿里云 ACR${C_RST}  国内服务器首选，速度快"; H8="${C_MUTED}注：内置服务端仍从 Docker Hub 拉取。${C_RST}" ;;
      dir) H1="${C_CYAN}安装目录${C_RST}"; H2="存放配置文件和数据，日后备份或迁移"; H3="直接打包这个目录即可。"; H5="${C_MUTED}当前路径：${C_RST}"; H6="${C_SOFT}$(wb_clip "$INSTALL_DIR" 38)${C_RST}"; if dir_writable "$INSTALL_DIR"; then H8="${C_MUTED}请选空目录或新目录，避免覆盖旧数据。${C_RST}"; else H8="${C_WARN}! 当前无写入权限，请换目录或用 sudo${C_RST}"; fi ;;
      web_port)
        H1="${C_CYAN}Web 访问端口${C_RST}"; H2="浏览器打开网页控制台使用的端口。"; H4="${C_OK}● 默认 21114，直接输入数字即可${C_RST}"; H5="${C_PRI}● 端口冲突时可改其他端口（如 8080）${C_RST}"
        if [ "$WB_PORT_USED" = 1 ]; then H7="${C_WARN}! 端口 ${WEB_PORT} 已被占用，建议更换端口。${C_RST}"; H8="${C_MUTED}配反向代理时，也可填 127.0.0.1:端口${C_RST}"
        else H7="${C_MUTED}搭配反向代理时，也可填 127.0.0.1:端口${C_RST}"; H8="${C_MUTED}仅限本机访问，不直接对外暴露。${C_RST}"
        fi ;;
      server)
        H1="${C_CYAN}内置配套服务端${C_RST}"; H2="是否一并部署 databk/rustdesk-server"; H3="（包含 ID 服务 hbbs 与中继 hbbr）。"; H5="${C_OK}● 开启${C_RST}  一站式配齐，需填公网中继并"; H6="        放行 21115-21119 端口"; H7="${C_MUTED}● 关闭${C_RST}  仅装控制台；若用官方或已有"; H8="        服务端，请保持关闭避免冲突"
        if [ "$HAS_HBB_CONFLICT" = 1 ]; then H9="${C_WARN}! 宿主机已有 hbbs/hbbr 容器，建议关闭${C_RST}"; else H9="${C_MUTED}可先关闭，装完后随时改 .env 开启。${C_RST}"; fi ;;
      relay)
        H1="${C_CYAN}公网中继地址${C_RST}"; H2="RustDesk 客户端连接中继用的地址，"; H3="格式：${C_SOFT}域名:21117${C_RST} 或 ${C_SOFT}公网IP:21117${C_RST}。"; H5="${C_MUTED}当前：${C_RST}${C_CYAN}$(wb_clip "${RELAY_ADDRESS:-(未填写)}" 30)${C_RST}"
        if [ -n "$HOST_IP" ]; then
          if [ "$HOST_IP_PRIVATE" = 1 ]; then H6="${C_WARN}本机内网：${HOST_IP}:21117${C_RST}"; H7="${C_MUTED}按 Tab 暂填，公网请换域名或公网IP。${C_RST}"
          else H6="${C_OK}本机检测：${HOST_IP}:21117${C_RST}"; H7="${C_MUTED}按 Tab 一键填入此地址。${C_RST}"
          fi
        else H6="${C_MUTED}请填写客户端公网可访问的地址。${C_RST}"
        fi
        H9="${C_MUTED}暂未准备？可先关闭「内置服务」。${C_RST}" ;;
      updater) H1="${C_CYAN}在线更新（WebUI 升级）${C_RST}"; H2="是否在网页后台启用一键更新按钮。"; H4="${C_OK}● 开启${C_RST}  网页点按钮升级，失败可自动"; H5="        回滚（需挂载 docker.sock）"; H6="${C_MUTED}● 关闭${C_RST}  仅提示有新版，需回服务器"; H7="        手动拉取镜像更新" ;;
      proxy)
        H1="${C_CYAN}更新代理（可选）${C_RST}"; H2="仅用于网页更新器连 GitHub 查新版，"; H3="不影响 Docker 拉取镜像。"
        if [ -n "$HTTPS_PROXY_VALUE" ]; then
          H5="${C_MUTED}当前：${C_RST}${C_CYAN}$(wb_clip "$(redact_url_userinfo "$HTTPS_PROXY_VALUE")" 30)${C_RST}"
          H7="${C_MUTED}按 Tab 填入建议，编辑时 Ctrl+U 清空${C_RST}"
        elif [ "$PROXY_SUGGEST_KIND" = "env" ] || [ "$PROXY_SUGGEST_KIND" = "port" ]; then
          H5="${C_MUTED}检测到代理：${C_RST}"; H6="${C_OK}$(wb_clip "$(redact_url_userinfo "$PROXY_SUGGEST")" 38)${C_RST}"; H7="${C_MUTED}按 Tab 一键填入。${C_RST}"
        else
          H5="连不上 GitHub 时再填写，例如："; H6="${C_SOFT}$(wb_clip "$PROXY_SUGGEST" 38)${C_RST}"; H7="${C_MUTED}按 Tab 填入模板，再改 IP 和端口。${C_RST}"
        fi
        case "$HTTPS_PROXY_VALUE" in
          http://127.0.0.1*|https://127.0.0.1*|http://localhost*|https://localhost*) H9="${C_WARN}! 容器内 localhost 无法连宿主机代理${C_RST}" ;;
          *) H9="${C_MUTED}能直连 GitHub 留空即可。${C_RST}" ;;
        esac ;;
      gh_token)
        H1="${C_CYAN}GitHub 令牌（可选）${C_RST}"; H2="用于避免网页检查更新时触发限流。"; H4="${C_OK}● 大多数情况直接留空即可${C_RST}"; H5="${C_PRI}● 若检查更新常报限流，填入只读的${C_RST}"; H6="  GitHub Token 即可提高请求配额"
        if [ -n "$GH_TOKEN_VALUE" ]; then H8="${C_MUTED}当前：${C_RST}${C_CYAN}$(wb_clip "$GH_TOKEN_VALUE" 30)${C_RST}"; else H8="${C_MUTED}明文显示方便核对，非必需项。${C_RST}"; fi ;;
      db) H1="${C_CYAN}数据库引擎${C_RST}"; H2="保存用户、设备、地址簿和审计日志。"; H4="${C_OK}● SQLite（推荐）${C_RST}"; H5="  开箱即用无需配置，数据存在本地"; H6="  文件，个人与中小团队首选。"; H7="${C_PRI}● MySQL / MariaDB${C_RST}"; H8="  连接已有的外部数据库（8.0+/10.6+）。" ;;
      db_host|db_port|db_user|db_name) H1="${C_CYAN}外部数据库连接${C_RST}"; H2="填写已建好的 MySQL / MariaDB 信息，"; H3="账号需具备建表与读写权限。"; H5="主机：${C_SOFT}$(wb_clip "$DB_HOST" 30)${C_RST}"; H6="端口：${C_SOFT}$DB_PORT${C_RST}  账号：${C_SOFT}$(wb_clip "$DB_USERNAME" 16)${C_RST}"; H7="库名：${C_SOFT}$(wb_clip "$DB_DATABASE" 30)${C_RST}"; if [ "$MODE" = "docker" ] && { [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; }; then H9="${C_WARN}! 容器内 localhost 无法连宿主机库！${C_RST}"; fi ;;
      db_pass) H1="${C_CYAN}数据库密码${C_RST}"; H2="外部 MySQL / MariaDB 账号的密码。"; H4="输入时自动遮挡，不会明文回显，"; H5="仅保存在安装目录的 .env 文件中。" ;;
      db_excl) H1="${C_CYAN}确认独享此数据库${C_RST}"; H2="外部库同时开启在线更新时必须确认。"; H4="网页升级失败时会自动回滚整个库，"; H5="请确认此库只给 Console 使用，没有"; H6="与其他业务混用，避免回滚误伤数据。"; H8="${C_MUTED}按空格确认，或关闭「在线更新」。${C_RST}" ;;
      startup) H1="${C_CYAN}启动方式${C_RST}"; H2="写完配置后是否立即拉镜像并启动。"; H4="${C_OK}● 立即启动（推荐）${C_RST}"; H5="  自动拉取镜像启动，完成后访问"; H6="  ${WEB_PORT} 端口创建首个管理员。"; H7="${C_PRI}● 仅写配置${C_RST}"; H8="  只生成 compose 和 .env，方便你先"; H9="  自行微调后再手动启动。" ;;
      backend_tag) H1="${C_CYAN}后端版本${C_RST}"; H2="选择要安装的官方后端正式版本。"; H4="默认 ${C_SOFT}latest${C_RST} 自动安装最新正式版，"; H5="也可指定版本号（如 ${C_SOFT}1.15.0${C_RST}）。"; H7="${C_MUTED}下载时自动校验官方文件完整性。${C_RST}" ;;
      web_tag) H1="${C_CYAN}前端版本${C_RST}"; H2="选择网页管理界面的官方版本。"; H4="保持 ${C_SOFT}latest${C_RST} 即可自动匹配兼容的"; H5="最新正式版，避免前后端不匹配。"; H7="${C_MUTED}下载时自动校验官方文件完整性。${C_RST}" ;;
      config_file) H1="${C_CYAN}初始配置（可选）${C_RST}"; H2="已有现成后端配置文件时可填写路径"; H3="直接导入。"; H5="全新安装留空即可，系统会自动生成"; H6="默认配置与随机密钥。" ;;
      install) H1="${C_OK}准备开始部署${C_RST}"; H2="确认左侧配置后将自动完成以下步骤："; H4="1. 检查安装目录与运行环境"; H5="2. 下载并校验官方部署文件"; H6="3. 生成包含随机密钥的 .env 配置"; H7="4. 启动服务并等待健康检查就绪"; H9="${C_OK}按 Enter 或 i 立即开始。${C_RST}" ;;
    esac
  else
    case "$1" in
      mode)
        H1="${C_CYAN}Deployment Mode${C_RST}"; H2="Choose how RustDesk Console runs."; H4="${C_OK}● Docker Compose (Recommended)${C_RST}"; H5="  Isolated, easy to upgrade; supports"; H6="  bundled server & WebUI updates."
        if systemd_available; then H7="${C_PRI}● Linux systemd${C_RST}"; H8="  Native Linux services, no Docker."
        else
          H7="${C_MUTED}○ Linux systemd (Unavailable here)${C_RST}"
          if [ "$OS_NAME" != "linux" ]; then H8="${C_WARN}  Non-Linux host; locked to Docker.${C_RST}"; elif [ "$HAS_SYSTEMD" != 1 ]; then H8="${C_WARN}  No systemd found; locked to Docker.${C_RST}"; elif [ "$(id -u)" != 0 ]; then H8="${C_WARN}  Requires root/sudo; locked to Docker.${C_RST}"; else H8="${C_WARN}  Needs apt/dnf/apk; locked to Docker.${C_RST}"; fi
        fi ;;
      registry) H1="${C_CYAN}Image Registry${C_RST}"; H2="Pick a mirror; all serve same images."; H4="${C_PRI}● docker.io${C_RST}   Default global mirror"; H5="${C_PRI}● ghcr.io${C_RST}     GitHub Container Reg."; H6="${C_OK}● Alibaba ACR${C_RST} Fastest in mainland CN"; H8="${C_MUTED}Note: hbbs/hbbr uses Docker Hub.${C_RST}" ;;
      dir) H1="${C_CYAN}Install Directory${C_RST}"; H2="Stores config and data. Back up this"; H3="folder anytime to migrate servers."; H5="${C_MUTED}Path:${C_RST}"; H6="${C_SOFT}$(wb_clip "$INSTALL_DIR" 38)${C_RST}"; if dir_writable "$INSTALL_DIR"; then H8="${C_MUTED}Use an empty or new folder for safety.${C_RST}"; else H8="${C_WARN}! Not writable; use \$HOME or sudo.${C_RST}"; fi ;;
      web_port)
        H1="${C_CYAN}Web UI Port${C_RST}"; H2="Port used to access the web console."; H4="${C_OK}● Default: 21114 (just enter a port)${C_RST}"; H5="${C_PRI}● Pick another (e.g. 8080) if in use${C_RST}"
        if [ "$WB_PORT_USED" = 1 ]; then H7="${C_WARN}! Port ${WEB_PORT} is busy; pick another.${C_RST}"; H8="${C_MUTED}Reverse proxy? Use 127.0.0.1:port${C_RST}"
        else H7="${C_MUTED}Behind a reverse proxy? You may use${C_RST}"; H8="${C_MUTED}127.0.0.1:port for localhost-only.${C_RST}"
        fi ;;
      server)
        H1="${C_CYAN}Bundled RustDesk Server${C_RST}"; H2="Deploy databk/rustdesk-server"; H3="(hbbs + hbbr) alongside Console."; H5="${C_OK}● on${C_RST}   All-in-one; needs relay addr"; H6="       and open ports 21115-21119"; H7="${C_MUTED}● off${C_RST}  Console only; keep off if you"; H8="       already run hbbs/hbbr"
        if [ "$HAS_HBB_CONFLICT" = 1 ]; then H9="${C_WARN}! Existing hbbs/hbbr found; keep off${C_RST}"; else H9="${C_MUTED}Can be enabled later in .env anytime.${C_RST}"; fi ;;
      relay)
        H1="${C_CYAN}Public Relay Address${C_RST}"; H2="Address RustDesk clients connect to."; H3="Format: ${C_SOFT}domain:21117${C_RST} or ${C_SOFT}ip:21117${C_RST}"; H5="${C_MUTED}Current: ${C_RST}${C_CYAN}$(wb_clip "${RELAY_ADDRESS:-(empty)}" 28)${C_RST}"
        if [ -n "$HOST_IP" ]; then
          if [ "$HOST_IP_PRIVATE" = 1 ]; then H6="${C_WARN}LAN IP: ${HOST_IP}:21117${C_RST}"; H7="${C_MUTED}Tab fills it; use public IP/DNS.${C_RST}"
          else H6="${C_OK}Detected: ${HOST_IP}:21117${C_RST}"; H7="${C_MUTED}Press Tab to autofill this address.${C_RST}"
          fi
        else H6="${C_MUTED}Must be reachable by clients.${C_RST}"
        fi
        H9="${C_MUTED}Not ready? Turn off Server for now.${C_RST}" ;;
      updater) H1="${C_CYAN}WebUI One-Click Updates${C_RST}"; H2="Enable the Update button in WebUI."; H4="${C_OK}● on${C_RST}   Upgrade from WebUI with auto"; H5="       rollback (mounts docker.sock)"; H6="${C_MUTED}● off${C_RST}  Notify only; upgrade manually"; H7="       via docker compose pull" ;;
      proxy)
        H1="${C_CYAN}Updater Proxy (Optional)${C_RST}"; H2="Used only by WebUI updater to reach"; H3="GitHub (does not affect docker pull)."
        if [ -n "$HTTPS_PROXY_VALUE" ]; then
          H5="${C_MUTED}Current: ${C_RST}${C_CYAN}$(wb_clip "$(redact_url_userinfo "$HTTPS_PROXY_VALUE")" 28)${C_RST}"
          H7="${C_MUTED}Tab fills suggestion; Ctrl+U clears.${C_RST}"
        elif [ "$PROXY_SUGGEST_KIND" = "env" ] || [ "$PROXY_SUGGEST_KIND" = "port" ]; then
          H5="${C_MUTED}Detected proxy:${C_RST}"; H6="${C_OK}$(wb_clip "$(redact_url_userinfo "$PROXY_SUGGEST")" 38)${C_RST}"; H7="${C_MUTED}Press Tab to autofill.${C_RST}"
        else
          H5="Only needed if GitHub is blocked:"; H6="${C_SOFT}$(wb_clip "$PROXY_SUGGEST" 38)${C_RST}"; H7="${C_MUTED}Press Tab for a quick template.${C_RST}"
        fi
        case "$HTTPS_PROXY_VALUE" in
          http://127.0.0.1*|https://127.0.0.1*|http://localhost*|https://localhost*) H9="${C_WARN}! localhost in Docker != host proxy${C_RST}" ;;
          *) H9="${C_MUTED}Leave empty if GitHub is reachable.${C_RST}" ;;
        esac ;;
      gh_token)
        H1="${C_CYAN}GitHub Token (Optional)${C_RST}"; H2="Prevents GitHub API rate limits when"; H3="checking for updates in WebUI."; H5="${C_OK}● Most users can leave this empty${C_RST}"; H6="${C_PRI}● Add a read-only token if update${C_RST}"; H7="  checks report rate-limit errors"
        if [ -n "$GH_TOKEN_VALUE" ]; then H9="${C_MUTED}Current: ${C_RST}${C_CYAN}$(wb_clip "$GH_TOKEN_VALUE" 28)${C_RST}"; else H9="${C_MUTED}Shown in plain text for easy review.${C_RST}"; fi ;;
      db) H1="${C_CYAN}Database Engine${C_RST}"; H2="Stores users, devices, books & logs."; H4="${C_OK}● SQLite (Recommended)${C_RST}"; H5="  Zero setup, stored in a local file."; H6="  Best for personal & team setups."; H7="${C_PRI}● MySQL / MariaDB${C_RST}"; H8="  Connect an existing DB (8.0+/10.6+)." ;;
      db_host|db_port|db_user|db_name) H1="${C_CYAN}External DB Connection${C_RST}"; H2="Details for your MySQL/MariaDB server."; H3="Account needs schema & read/write."; H5="Host: ${C_SOFT}$(wb_clip "$DB_HOST" 30)${C_RST}"; H6="Port: ${C_SOFT}$DB_PORT${C_RST}  User: ${C_SOFT}$(wb_clip "$DB_USERNAME" 16)${C_RST}"; H7="Name: ${C_SOFT}$(wb_clip "$DB_DATABASE" 30)${C_RST}"; if [ "$MODE" = "docker" ] && { [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; }; then H9="${C_WARN}! localhost in Docker != host DB!${C_RST}"; fi ;;
      db_pass) H1="${C_CYAN}Database Password${C_RST}"; H2="Password for your external DB user."; H4="Hidden while typing and saved only"; H5="to .env in the install directory." ;;
      db_excl) H1="${C_CYAN}Dedicated DB Schema${C_RST}"; H2="Required for external DB + updater."; H4="Failed updates roll back the whole"; H5="schema; confirm no other app shares"; H6="this database."; H8="${C_MUTED}Space to confirm, or disable Updater.${C_RST}" ;;
      startup) H1="${C_CYAN}Startup Behavior${C_RST}"; H2="Start containers right after setup?"; H4="${C_OK}● start now (Recommended)${C_RST}"; H5="  Pull, start & check health, then"; H6="  open :${WEB_PORT}/setup in browser."; H7="${C_PRI}● files only${C_RST}"; H8="  Write compose + .env only so you"; H9="  can review or customize first." ;;
      backend_tag) H1="${C_CYAN}Backend Release Tag${C_RST}"; H2="Official prebuilt backend release."; H4="Use ${C_SOFT}latest${C_RST} for newest stable, or pin"; H5="a version tag (e.g. ${C_SOFT}1.15.0${C_RST})."; H7="${C_MUTED}Automatically verifies file checksums.${C_RST}" ;;
      web_tag) H1="${C_CYAN}Web UI Release Tag${C_RST}"; H2="Official Web UI release version."; H4="Keep ${C_SOFT}latest${C_RST} to match a compatible"; H5="stable frontend automatically."; H7="${C_MUTED}Automatically verifies file checksums.${C_RST}" ;;
      config_file) H1="${C_CYAN}Initial Config (Optional)${C_RST}"; H2="Path to an existing backend .env"; H3="file to import directly."; H5="Leave empty on fresh installs to"; H6="generate defaults and keys." ;;
      install) H1="${C_OK}Ready to Install${C_RST}"; H2="Confirm settings to automatically:"; H4="1. Check directory & host runtime"; H5="2. Fetch & verify official files"; H6="3. Create .env with random secrets"; H7="4. Start stack & wait for health check"; H9="${C_OK}Press Enter or i to begin.${C_RST}" ;;
    esac
  fi
}

wb_help_line() {
  case "$1" in
    1) printf '%s' "$H1" ;; 2) printf '%s' "$H2" ;; 3) printf '%s' "$H3" ;; 4) printf '%s' "$H4" ;;
    5) printf '%s' "$H5" ;; 6) printf '%s' "$H6" ;; 7) printf '%s' "$H7" ;; 8) printf '%s' "$H8" ;; 9) printf '%s' "$H9" ;;
  esac
}

wb_render_row() {
  _wrr_id="$1"; _wrr_act=0; if [ "$_wrr_id" = "$WB_SEL_ID" ]; then _wrr_act=1; fi
  if [ "$_wrr_id" = "install" ]; then
    _wrr_cta="${G_PLAY} $(L "开始安装" "Install Now")"
    if [ "$_wrr_act" = 1 ]; then printf '  %s%s%s   %s%s%s  %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$C_OK" "$G_PTR" "$C_RST" "$C_CTA" "$_wrr_cta" "$C_RST"
    else printf '  %s%s%s       %s%s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_OK" "$_wrr_cta" "$C_RST"
    fi
    return 0
  fi

  _wrr_zh=""; _wrr_en=""; _wrr_val=""; _wrr_vc="$C_SOFT"; _wrr_tag=""
  case "$_wrr_id" in
    mode)
      _wrr_zh="部署方式"; _wrr_en="Mode"; _wrr_vc="$C_PRI"
      if [ "$MODE" = "systemd" ]; then _wrr_val="${G_LT} Linux systemd ${G_RT}"
      elif systemd_available; then _wrr_val="${G_LT} Docker Compose ${G_RT}"
      else _wrr_val="Docker Compose"
      fi ;;
    registry) _wrr_zh="镜像仓库"; _wrr_en="Registry"; _wrr_vc="$C_PRI"; _wrr_val="${G_LT} $(wb_reg_label) ${G_RT}" ;;
    dir) _wrr_zh="安装目录"; _wrr_en="Install Dir"; _wrr_val="$(wb_clip "$INSTALL_DIR" 21)" ;;
    web_port) _wrr_zh="访问端口"; _wrr_en="Web Port"; _wrr_val="$(wb_clip "$WEB_PORT_SPEC" 21)"; if [ "$WB_PORT_USED" = 1 ]; then _wrr_vc="$C_WARN"; else _wrr_vc="$C_CYAN"; fi ;;
    server) _wrr_zh="内置服务"; _wrr_en="Server"; _wrr_tag="hbbs+hbbr"; if profiles_include "server"; then _wrr_val="${G_ON} $(L "开启" "on")"; _wrr_vc="$C_OK"; else _wrr_val="${G_OFF} $(L "关闭" "off")"; _wrr_vc="$C_MUTED"; fi ;;
    relay) _wrr_zh="公网中继"; _wrr_en="Relay"; if [ -n "$RELAY_ADDRESS" ]; then _wrr_val="$(wb_clip "$RELAY_ADDRESS" 21)"; _wrr_vc="$C_CYAN"; else _wrr_vc="$C_WARN"; _wrr_val="($(L "必填" "required"))"; fi ;;
    updater) _wrr_zh="在线更新"; _wrr_en="Updater"; _wrr_tag="WebUI"; if profiles_include "updater"; then _wrr_val="${G_ON} $(L "开启" "on")"; _wrr_vc="$C_OK"; else _wrr_val="${G_OFF} $(L "关闭" "off")"; _wrr_vc="$C_MUTED"; fi ;;
    proxy) _wrr_zh="更新代理"; _wrr_en="Proxy"; if [ -n "$HTTPS_PROXY_VALUE" ]; then _wrr_val="$(wb_clip "$(redact_url_userinfo "$HTTPS_PROXY_VALUE")" 21)"; else _wrr_val="($(L "未配置" "none"))"; _wrr_vc="$C_MUTED"; fi ;;
    gh_token) _wrr_zh="更新令牌"; _wrr_en="GH Token"; if [ -n "$GH_TOKEN_VALUE" ]; then _wrr_val="$(wb_clip "$GH_TOKEN_VALUE" 21)"; else _wrr_val="($(L "未配置" "none"))"; _wrr_vc="$C_MUTED"; _wrr_tag="GitHub"; fi ;;
    db) _wrr_zh="数据引擎"; _wrr_en="Database"; _wrr_vc="$C_PRI"; case "$DB_TYPE" in sqlite) _wrr_val="${G_LT} SQLite ${G_RT}" ;; mysql) _wrr_val="${G_LT} MySQL ${G_RT}" ;; mariadb) _wrr_val="${G_LT} MariaDB ${G_RT}" ;; esac ;;
    db_host) _wrr_zh="主机地址"; _wrr_en="DB Host"; _wrr_val="$(wb_clip "$DB_HOST" 21)" ;;
    db_port) _wrr_zh="服务端口"; _wrr_en="DB Port"; _wrr_val="$DB_PORT" ;;
    db_user) _wrr_zh="用户账号"; _wrr_en="DB User"; _wrr_val="$(wb_clip "$DB_USERNAME" 21)" ;;
    db_name) _wrr_zh="目标库名"; _wrr_en="DB Name"; _wrr_val="$(wb_clip "$DB_DATABASE" 21)" ;;
    db_pass) _wrr_zh="连接密码"; _wrr_en="DB Pass"; if [ -n "$DB_PASSWORD_VALUE" ]; then _wrr_val="$(mask_dots "$(wb_clip "$DB_PASSWORD_VALUE" 18)")"; else _wrr_val="($(L "空" "empty"))"; _wrr_vc="$C_MUTED"; fi ;;
    db_excl) _wrr_zh="独享此库"; _wrr_en="Excl. DB"; if [ "$MYSQL_EXCLUSIVE_SCHEMA" = 1 ]; then _wrr_val="${G_ON} $(L "已确认" "yes")"; _wrr_vc="$C_OK"; else _wrr_val="${G_OFF} $(L "未确认" "no")"; _wrr_vc="$C_WARN"; fi ;;
    startup) _wrr_zh="启动方式"; _wrr_en="Startup"; _wrr_vc="$C_PRI"; if [ "$NO_START" = 1 ]; then _wrr_val="${G_LT} $(L "仅写配置" "files only") ${G_RT}"; else _wrr_val="${G_LT} $(L "立即启动" "start now") ${G_RT}"; fi ;;
    backend_tag) _wrr_zh="后端版本"; _wrr_en="Backend"; _wrr_val="$(wb_clip "$BACKEND_TAG" 21)" ;;
    web_tag) _wrr_zh="前端版本"; _wrr_en="Web UI"; _wrr_val="$(wb_clip "$WEB_TAG" 21)" ;;
    config_file) _wrr_zh="初始配置"; _wrr_en="Config"; if [ -n "$CONFIG_FILE" ]; then _wrr_val="$(wb_clip "$CONFIG_FILE" 21)"; else _wrr_val="($(L "自动生成" "auto"))"; _wrr_vc="$C_MUTED"; fi ;;
  esac

  if [ "$_wrr_act" = 1 ]; then _wrr_p="${C_CYAN}${G_PTR}${C_RST}"; _wrr_lc="$C_WHITE"; else _wrr_p=" "; _wrr_lc="$C_MUTED"; fi
  if [ "$UI_LANG" = "zh" ]; then _wrr_lbl="$(printf '%s   ' "$_wrr_zh")"; else _wrr_lbl="$(printf '%-11s' "$_wrr_en")"; fi

  if [ "$WB_EDITING" = "$_wrr_id" ]; then
    _wrr_ep=$((WB_EDIT_LIM - WB_EDIT_VLEN)); if [ "$_wrr_ep" -lt 0 ]; then _wrr_ep=0; fi
    printf '  %s%s%s  %s %s%s%s%s %s%s%s%s' \
      "$C_BDR" "$G_VL" "$C_RST" "$_wrr_p" "$_wrr_lc" "$_wrr_lbl" "$C_CYAN" "$G_CUR" \
      "$C_EDIT" "$WB_EDIT_VIEW" "$(repeat_glyph " " "$_wrr_ep")" "$C_RST"
  elif [ "$_wrr_act" = 1 ]; then
    printf '  %s%s%s  %s %s%s%s %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$_wrr_p" "$_wrr_lc" "$_wrr_lbl" "$C_RST" "$C_PILL" "$_wrr_val" "$C_RST"
    if [ -n "$_wrr_tag" ]; then printf ' %s%s%s' "$C_MUTED" "$_wrr_tag" "$C_RST"; fi
  else
    printf '  %s%s%s    %s%s%s  %s%s%s' "$C_BDR" "$G_VL" "$C_RST" "$_wrr_lc" "$_wrr_lbl" "$C_RST" "$_wrr_vc" "$_wrr_val" "$C_RST"
    if [ -n "$_wrr_tag" ]; then printf '  %s%s%s' "$C_MUTED" "$_wrr_tag" "$C_RST"; fi
  fi
}

wb_edit_view() {
  # Split-buffer (WB_EL + WB_ER) sliding viewport; ASCII sliced BEFORE multibyte UTF-8 masking
  _wev_l="${#WB_EL}"; _wev_full="${WB_EL}${WB_ER}"; _wev_n="${#_wev_full}"; _wev_w="$WB_EDIT_LIM"
  if [ -n "$_wev_n" ] && [ "$_wev_n" -le "$_wev_w" ]; then
    WB_EOFF=0; _wev_vis="$_wev_full"; _wev_lo=0; _wev_ro=0
  else
    _wev_max=$((_wev_n - _wev_w))
    [ "$WB_EOFF" -le "$_wev_max" ] || WB_EOFF="$_wev_max"
    [ "$WB_EOFF" -ge 0 ] || WB_EOFF=0
    if [ "$WB_EOFF" -gt 0 ] && [ "$_wev_l" -le "$WB_EOFF" ]; then WB_EOFF=$((_wev_l - 1)); [ "$WB_EOFF" -ge 0 ] || WB_EOFF=0; fi
    if [ $((WB_EOFF + _wev_w)) -lt "$_wev_n" ] && [ "$_wev_l" -ge $((WB_EOFF + _wev_w - 1)) ]; then
      WB_EOFF=$((_wev_l - _wev_w + 2)); [ "$WB_EOFF" -le "$_wev_max" ] || WB_EOFF="$_wev_max"
    elif [ "$_wev_l" -gt $((WB_EOFF + _wev_w)) ]; then WB_EOFF=$((_wev_l - _wev_w))
    fi
    _wev_vis="$_wev_full"; _wev_k="$WB_EOFF"; _wev_lo=0; _wev_ro=0
    while [ "$_wev_k" -gt 0 ]; do _wev_vis="${_wev_vis#?}"; _wev_k=$((_wev_k - 1)); done
    while [ "${#_wev_vis}" -gt "$_wev_w" ]; do _wev_vis="${_wev_vis%?}"; done
    if [ "$WB_EOFF" -gt 0 ]; then _wev_lo=1; _wev_vis="${_wev_vis#?}"; fi
    if [ $((WB_EOFF + _wev_w)) -lt "$_wev_n" ]; then _wev_ro=1; _wev_vis="${_wev_vis%?}"; fi
  fi
  WB_EDIT_VLEN="${#_wev_vis}"; WB_EDIT_COFF=$((_wev_l - WB_EOFF))
  if [ "$WB_EDIT_SECRET" = 1 ]; then _wev_vis="$(mask_dots "$_wev_vis")"; fi
  if [ "$USE_UTF8" = 1 ]; then _wev_el="…"; else _wev_el="~"; fi
  if [ "$_wev_lo" = 1 ]; then _wev_vis="${_wev_el}${_wev_vis}"; WB_EDIT_VLEN=$((WB_EDIT_VLEN + 1)); fi
  if [ "$_wev_ro" = 1 ]; then _wev_vis="${_wev_vis}${_wev_el}"; WB_EDIT_VLEN=$((WB_EDIT_VLEN + 1)); fi
  WB_EDIT_VIEW="$_wev_vis"
}

wb_paint_edit_box() {
  if [ "$TUI_ALT_ACTIVE" != 1 ]; then wb_render; return 0; fi
  wb_edit_view
  _wpe_pad=$((WB_EDIT_LIM - WB_EDIT_VLEN)); if [ "$_wpe_pad" -lt 0 ]; then _wpe_pad=0; fi
  printf '\033[?2026h\033[%d;%dH%s%s%s%s\033[%d;%dH\033[?25h\033[?2026l' \
    "$WB_EDIT_ROW" "$WB_EDIT_COL" "$C_EDIT" "$WB_EDIT_VIEW" "$(repeat_glyph " " "$_wpe_pad")" "$C_RST" \
    "$WB_EDIT_ROW" "$((WB_EDIT_COL + WB_EDIT_COFF))" >&3
}

wb_refresh_port_state() {
  if [ "$WB_PORT_CHK" != "$WEB_PORT" ]; then
    WB_PORT_CHK="$WEB_PORT"; WB_PORT_USED=0
    if [ "$DRY_RUN" != 1 ] && port_in_use "$WEB_PORT" tcp; then WB_PORT_USED=1; fi
  fi
}

wb_render() {
  if [ "$TUI_RAW_READY" = 1 ]; then tui_measure_size; fi
  wb_refresh_port_state; wb_build_rows; wb_load_help "$WB_SEL_ID"
  _wr_opt_cnt=0; _wr_edit_idx=0
  for _wr_r in $WB_ROWS; do
    if [ "$_wr_r" = "install" ]; then continue; fi
    _wr_opt_cnt=$((_wr_opt_cnt + 1))
    if [ "$_wr_r" = "$WB_EDITING" ]; then _wr_edit_idx="$_wr_opt_cnt"; fi
  done
  _wr_body="$_wr_opt_cnt"
  if [ "$TUI_SPLIT" = 1 ] && [ "$_wr_body" -lt 9 ]; then _wr_body=9; fi
  _wr_full_top=8; if [ "$USE_UTF8" != 1 ]; then _wr_full_top=6; fi
  if [ "$TUI_ROWS" -gt 0 ] && [ $((_wr_full_top + 11 + _wr_body)) -gt "$TUI_ROWS" ]; then _wr_compact=1; _wr_top_h=3; _wr_gap=0
  else _wr_compact=0; _wr_top_h="$_wr_full_top"; _wr_gap=1
  fi
  _wr_total=$((_wr_top_h + _wr_gap + 1 + _wr_body + 1 + 1 + 1 + 4 + _wr_gap + 1))
  _wr_scroll=0
  if [ "$TUI_ROWS" -gt 0 ] && [ "$_wr_total" -gt "$TUI_ROWS" ]; then _wr_scroll=$((_wr_total - TUI_ROWS)); fi
  WB_EDIT_ROW=$((_wr_top_h + _wr_gap + 1 + _wr_edit_idx - _wr_scroll))
  if [ "$WB_EDIT_ROW" -lt 1 ]; then WB_EDIT_ROW=1; fi
  WB_EDIT_COL=21; WB_EDIT_LIM=22; if [ "$TUI_SPLIT" != 1 ]; then WB_EDIT_LIM=46; fi
  if [ -n "$WB_EDITING" ]; then wb_edit_view; fi

  _wr_frame="$(
    tui_topbar "setup" "$_wr_compact"
    if [ "$_wr_gap" = 1 ]; then printf '%s\n' "$C_EL"; fi
    if [ "$TUI_SPLIT" = 1 ]; then
      if [ "$UI_LANG" = "zh" ]; then tui_split_top "部署配置" 8 "选项说明" 8; else tui_split_top "Configuration" 13 "Details" 7; fi
      _wr_idx=0
      for _wr_r in $WB_ROWS; do
        if [ "$_wr_r" = "install" ]; then continue; fi
        _wr_idx=$((_wr_idx + 1))
        wb_render_row "$_wr_r"
        printf '%s\033[45G%s%s  %s%s  %s' "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST" "$(wb_help_line "$_wr_idx")"; tui_rb "$C_BDR"
      done
      while [ "$_wr_idx" -lt "$_wr_body" ]; do
        _wr_idx=$((_wr_idx + 1))
        printf '  %s%s%s%s\033[45G%s%s  %s%s  %s' "$C_BDR" "$G_VL" "$C_RST" "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST" "$(wb_help_line "$_wr_idx")"; tui_rb "$C_BDR"
      done
      printf '  %s%s%s%s\033[45G%s%s  %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST"; tui_rb "$C_BDR"
      wb_render_row "install"
      printf '%s\033[45G%s%s  %s%s' "$C_EL" "$C_BDR" "$G_VL" "$G_VL" "$C_RST"; tui_rb "$C_BDR"
      tui_split_bot
    else
      if [ "$UI_LANG" = "zh" ]; then tui_panel_top "$G_DIAM" "部署配置" 8; else tui_panel_top "$G_DIAM" "Configuration" 13; fi
      for _wr_r in $WB_ROWS; do
        if [ "$_wr_r" = "install" ]; then printf '  %s%s%s' "$C_BDR" "$G_VL" "$C_RST"; tui_rb "$C_BDR"; fi
        wb_render_row "$_wr_r"; tui_rb "$C_BDR"
      done
      tui_rule_line "$C_BDR" "$G_BL" "$G_BR"
    fi

    if [ "$UI_LANG" = "zh" ]; then tui_panel_top "$G_STAR" "实时预览" 8; else tui_panel_top "$G_STAR" "Preview" 7; fi
    if [ "$MODE" = "docker" ]; then
      _wr_dc=24; if [ "$TUI_SPLIT" != 1 ]; then _wr_dc=16; fi
      _wr_p1="${C_CH_B} Docker Compose ${C_RST} ${C_CH_S} $(wb_clip "$INSTALL_DIR" "$_wr_dc") ${C_RST}"
      if [ "$WEB_PORT_SPEC" != "21114" ]; then _wr_p1="${_wr_p1} ${C_CH_T} :${WEB_PORT} ${C_RST}"; fi
      _wr_p1="${_wr_p1} ${C_CH_T} $(wb_reg_label) ${C_RST} ${C_CH_V} ${DB_TYPE} ${C_RST}"
      if [ -n "$PROFILES" ]; then _wr_p1="${_wr_p1} ${C_CH_G} ${PROFILES} ${C_RST}"; fi
    else
      _wr_p1="${C_CH_B} Linux systemd ${C_RST} ${C_CH_T} backend:${BACKEND_TAG} ${C_RST} ${C_CH_V} web:${WEB_TAG} ${C_RST}"
    fi
    printf '  %s%s%s  %s' "$C_BDR" "$G_VL" "$C_RST" "$_wr_p1"; tui_rb "$C_BDR"

    if [ -n "$WB_ERR" ]; then
      printf '  %s%s%s  %s %s %s %s' "$C_BDR" "$G_VL" "$C_RST" "$C_ERRBG" "$G_ERR" "$WB_ERR" "$C_RST"
    elif [ "$MODE" = "docker" ] && ! dir_writable "$INSTALL_DIR"; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "无权写入安装目录 — 请改到 \$HOME 下或用 sudo 重新运行" "No write permission for Install Dir — use \$HOME or sudo")" "$C_RST"
    elif [ "$MODE" = "docker" ] && profiles_include "server" && [ "$HAS_HBB_CONFLICT" = 1 ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "宿主机已有 hbbs/hbbr 容器，开启内置服务会冲突 — 建议关闭" "Existing hbbs/hbbr container found — disable bundled server")" "$C_RST"
    elif [ "$MODE" = "docker" ] && profiles_include "server" && [ -z "$RELAY_ADDRESS" ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "已启用内置服务，请在「公网中继」按 Enter 填写中继地址" "Bundled server is on — press Enter on Relay")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$DB_TYPE" != "sqlite" ] && profiles_include "updater" && [ "$MYSQL_EXCLUSIVE_SCHEMA" != 1 ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "外部数据库 + 在线更新 — 请先确认「独享此库」" "External DB + updater requires Exclusive DB set to yes")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$DB_TYPE" != "sqlite" ] && { [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; }; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "容器内 localhost 指向容器自身，通常无法连到宿主机数据库" "Inside Docker, localhost points to the container itself, not host DB")" "$C_RST"
    elif [ "$MODE" = "systemd" ] && { [ "$OS_NAME" != "linux" ] || [ "$HAS_SYSTEMD" != 1 ] || [ "$(id -u)" != 0 ]; }; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "当前环境不支持 systemd 原生部署（需 Linux + systemd + root）" "systemd mode requires Linux + active systemd + root")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$NO_START" != 1 ] && [ "$DOCKER_STATE" = "daemon" ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "Docker 未启动或无权访问 — 请启动 Docker、用 sudo 或切仅写配置" "Docker daemon unreachable — start Docker, use sudo, or files only")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$NO_START" != 1 ] && [ "$DOCKER_STATE" = "no_compose" ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "缺少 Docker Compose v2 插件 — 请升级 Docker 或切仅写配置" "Docker Compose v2 plugin missing — upgrade Docker or files only")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$NO_START" != 1 ] && [ "$HAS_DOCKER" != 1 ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "未检测到 Docker — 安装时可自动安装或仅写入配置" "Docker not found — install can add Docker or write files only")" "$C_RST"
    elif [ "$MODE" = "docker" ] && [ "$NO_START" != 1 ] && [ "$WB_PORT_USED" = 1 ]; then
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_WARN" "$G_WARN" "$(L "端口 ${WEB_PORT} 已被占用 — 可在「访问端口」修改端口（如 8080）" "Port ${WEB_PORT} is in use — edit Web Port above (e.g. 8080)")" "$C_RST"
    else
      printf '  %s%s%s  %s%s %s%s' "$C_BDR" "$G_VL" "$C_RST" "$C_OK" "$G_OK" "$(L "配置就绪 — 按 i 或回车「开始安装」立即部署" "Ready — press i or Enter on Install Now")" "$C_RST"
    fi
    tui_rb "$C_BDR"
    tui_rule_line "$C_BDR" "$G_BL" "$G_BR"
    if [ "$_wr_gap" = 1 ]; then printf '%s\n' "$C_EL"; fi
    printf '  '

    if [ -n "$WB_EDITING" ]; then
      tui_keycap "Enter" "$(L "保存" "save")"; printf ' '
      tui_keycap "Esc" "$(L "取消" "cancel")"; printf ' '
      tui_keycap "←→" "$(L "移动" "move")"; printf ' '
      if [ "$WB_EDITING" = "relay" ] && [ -n "$HOST_IP" ]; then
        if [ "$HOST_IP_PRIVATE" = 1 ]; then tui_keycap "Tab" "$(L "填内网IP" "LAN IP")"; else tui_keycap "Tab" "$(L "填入本机" "host IP")"; fi
        printf ' '
      elif [ "$WB_EDITING" = "proxy" ] && [ -n "$PROXY_SUGGEST" ]; then
        if [ "$PROXY_SUGGEST_KIND" = "tpl" ]; then tui_keycap "Tab" "$(L "填模板" "template")"; else tui_keycap "Tab" "$(L "填代理" "detected")"; fi
        printf ' '
      fi
      tui_keycap "BS" "$(L "删除" "del")"; printf ' '
      tui_keycap "Ctrl+U" "$(L "清空" "clear")"; printf '%s%s' "$C_EL" "$C_ED"
      if [ "$TUI_ALT_ACTIVE" = 1 ]; then
        printf '\033[%d;%dH\033[?25h' "$WB_EDIT_ROW" "$((WB_EDIT_COL + WB_EDIT_COFF))"
      else printf '\n'
      fi
    else
      tui_keycap "↑↓" "$(L "移动" "move")"; printf ' '
      tui_keycap "←→" "$(L "切换" "switch")"; printf ' '
      tui_keycap "Enter" "$(L "编辑" "edit")"; printf ' '
      tui_keycap "i" "$(L "安装" "install")"; printf ' '
      tui_keycap "l" "$(L "语言" "lang")"
      if [ "$LANG_SET" != 1 ] || [ "$EXIST_SKIP" = 1 ]; then printf ' '; tui_keycap "Esc" "$(L "返回" "back")"; fi
      printf ' '; tui_keycap "q" "$(L "退出" "quit")"; printf '%s%s' "$C_EL" "$C_ED"
      if [ "$TUI_ALT_ACTIVE" != 1 ]; then printf '\n'; fi
    fi
  )"
  tui_flush "$_wr_frame"
}

wb_edit_inline() {
  _wei_id="$1"; WB_EL="$2"; WB_ER=""; WB_EOFF=0; WB_EDIT_SECRET="$3"; _wei_val="$4"; _wei_bad=0
  WB_EDITING="$_wei_id"; WB_ERR=""; wb_render
  while :; do
    _wei_dec="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tu1 | tr -d ' \t\r\n' || true)"
    case "$_wei_dec" in
      "") WB_EDITING=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '\033[?25l' >&3; fi; return 3 ;;
      1) WB_ER="${WB_EL}${WB_ER}"; WB_EL=""; wb_paint_edit_box ;;
      5) WB_EL="${WB_EL}${WB_ER}"; WB_ER=""; wb_paint_edit_box ;;
      9)
        if [ "$WB_EDITING" = "relay" ] && [ -n "$HOST_IP" ]; then _wei_bad=0; WB_ERR=""; WB_EL="${HOST_IP}:21117"; WB_ER=""; WB_EOFF=0; wb_paint_edit_box
        elif [ "$WB_EDITING" = "proxy" ] && [ -n "$PROXY_SUGGEST" ]; then _wei_bad=0; WB_ERR=""; WB_EL="$PROXY_SUGGEST"; WB_ER=""; WB_EOFF=0; wb_paint_edit_box
        fi ;;
      10|13)
        if [ "$_wei_bad" = 1 ]; then wb_render; continue; fi
        _wei_buf="${WB_EL}${WB_ER}"
        if [ -n "$_wei_val" ] && ! wb_run_validator "$_wei_val" "$_wei_buf"; then wb_render; continue; fi
        WB_EDITING=""; WB_ERR=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '\033[?25l' >&3; fi; TUI_RESULT="$_wei_buf"; return 0 ;;
      8|127) _wei_bad=0; WB_ERR=""; if [ -n "$WB_EL" ]; then WB_EL="${WB_EL%?}"; wb_paint_edit_box; fi ;;
      21) _wei_bad=0; WB_ERR=""; WB_EL=""; WB_ER=""; WB_EOFF=0; wb_paint_edit_box ;;
      27)
        stty -icanon -echo min 0 time 1 <&4 2>/dev/null || true
        _wei_d2="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tu1 | tr -d ' \t\r\n' || true)"
        if [ "$_wei_d2" = "91" ] || [ "$_wei_d2" = "79" ]; then
          _wei_d3="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tu1 | tr -d ' \t\r\n' || true)"; _wei_d4=""
          if [ -n "$_wei_d3" ] && [ "$_wei_d3" -ge 48 ] && [ "$_wei_d3" -le 57 ]; then
            _wei_d4="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tu1 | tr -d ' \t\r\n' || true)"
            while [ -n "$_wei_d4" ] && [ "$_wei_d4" -lt 64 ]; do _wei_d4="$(dd bs=1 count=1 <&4 2>/dev/null | od -An -tu1 | tr -d ' \t\r\n' || true)"; done
          fi
          stty -icanon -echo min 1 time 0 <&4 2>/dev/null || true
          case "${_wei_d3}:${_wei_d4}" in
            68:) if [ -n "$WB_EL" ]; then _wei_mv="${WB_EL#"${WB_EL%?}"}"; WB_EL="${WB_EL%?}"; WB_ER="${_wei_mv}${WB_ER}"; wb_paint_edit_box; fi ;;
            67:) if [ -n "$WB_ER" ]; then _wei_mv="${WB_ER%"${WB_ER#?}"}"; WB_ER="${WB_ER#?}"; WB_EL="${WB_EL}${_wei_mv}"; wb_paint_edit_box; fi ;;
            72:|49:126) WB_ER="${WB_EL}${WB_ER}"; WB_EL=""; wb_paint_edit_box ;;
            70:|52:126) WB_EL="${WB_EL}${WB_ER}"; WB_ER=""; wb_paint_edit_box ;;
            51:126) if [ -n "$WB_ER" ]; then WB_ER="${WB_ER#?}"; wb_paint_edit_box; fi ;;
          esac
        else
          stty -icanon -echo min 1 time 0 <&4 2>/dev/null || true; WB_EDITING=""; WB_ERR=""; if [ "$TUI_ALT_ACTIVE" = 1 ]; then printf '\033[?25l' >&3; fi; return 2
        fi ;;
      *)
        if [ "$_wei_dec" -ge 32 ] && [ "$_wei_dec" -le 126 ]; then
          WB_EL="${WB_EL}$(printf '%b' "\\0$(printf '%03o' "$_wei_dec")")"; wb_paint_edit_box
        elif [ "$_wei_dec" -ge 128 ]; then
          _wei_bad=1
          WB_ERR="$(L "原位编辑仅支持 ASCII 字符（按 Ctrl+U 重输，或用 CLI/环境变量）" "Inline editor accepts ASCII only (Ctrl+U to retry, or use CLI/env)")"
          if [ "$_wei_dec" -ge 192 ]; then wb_render; fi
        fi ;;
    esac
  done
}

wb_cycle_row() {
  _wcr_id="$1"; _wcr_dir="$2"; WB_ERR=""
  case "$_wcr_id" in
    mode) if [ "$MODE" = "docker" ]; then if systemd_available; then MODE="systemd"; fi; else MODE="docker"; fi ;;
    registry) case "${_wcr_dir}:${REGISTRY}" in left:docker.io|right:ghcr.io) REGISTRY="$ACR_REGISTRY" ;; right:docker.io|left:"$ACR_REGISTRY") REGISTRY="ghcr.io" ;; *) REGISTRY="docker.io" ;; esac ;;
    server) normalize_profiles "$(toggle_csv_item "$PROFILES" "server")" ;;
    updater) normalize_profiles "$(toggle_csv_item "$PROFILES" "updater")" ;;
    db) case "${_wcr_dir}:${DB_TYPE}" in left:sqlite|right:mysql) DB_TYPE="mariadb" ;; left:mysql|right:mariadb) DB_TYPE="sqlite" ;; *) DB_TYPE="mysql" ;; esac ;;
    db_excl) if [ "$MYSQL_EXCLUSIVE_SCHEMA" = 1 ]; then MYSQL_EXCLUSIVE_SCHEMA=0; else MYSQL_EXCLUSIVE_SCHEMA=1; fi ;;
    startup) if [ "$NO_START" = 1 ]; then NO_START=0; else NO_START=1; fi ;;
    *) return 1 ;;
  esac
}

wb_activate_row() {
  _war_rc=0
  case "$WB_SEL_ID" in
    mode|registry|server|updater|db|db_excl|startup) wb_cycle_row "$WB_SEL_ID" "right" || true ;;
    dir) wb_edit_inline "dir" "$INSTALL_DIR" 0 "val_interactive_dir" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then validate_install_dir "$TUI_RESULT"; fi ;;
    web_port) wb_edit_inline "web_port" "$WEB_PORT_SPEC" 0 "val_interactive_web_port" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then validate_web_port "$TUI_RESULT"; fi ;;
    relay) wb_edit_inline "relay" "$RELAY_ADDRESS" 0 "val_interactive_relay" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then RELAY_ADDRESS="$TUI_RESULT"; fi ;;
    proxy) wb_edit_inline "proxy" "$HTTPS_PROXY_VALUE" 0 "val_interactive_proxy" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then HTTPS_PROXY_VALUE="$TUI_RESULT"; fi ;;
    gh_token) wb_edit_inline "gh_token" "$GH_TOKEN_VALUE" 0 "" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then GH_TOKEN_VALUE="$TUI_RESULT"; fi ;;
    db_host) wb_edit_inline "db_host" "$DB_HOST" 0 "val_interactive_nonempty" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then DB_HOST="$TUI_RESULT"; fi ;;
    db_port) wb_edit_inline "db_port" "$DB_PORT" 0 "val_interactive_port" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then DB_PORT="$TUI_RESULT"; fi ;;
    db_user) wb_edit_inline "db_user" "$DB_USERNAME" 0 "val_interactive_nonempty" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then DB_USERNAME="$TUI_RESULT"; fi ;;
    db_name) wb_edit_inline "db_name" "$DB_DATABASE" 0 "val_interactive_nonempty" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then DB_DATABASE="$TUI_RESULT"; fi ;;
    db_pass) wb_edit_inline "db_pass" "$DB_PASSWORD_VALUE" 1 "" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then DB_PASSWORD_VALUE="$TUI_RESULT"; fi ;;
    backend_tag) wb_edit_inline "backend_tag" "$BACKEND_TAG" 0 "val_interactive_tag" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then BACKEND_TAG="$TUI_RESULT"; fi ;;
    web_tag) wb_edit_inline "web_tag" "$WEB_TAG" 0 "val_interactive_tag" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then WEB_TAG="$TUI_RESULT"; fi ;;
    config_file) wb_edit_inline "config_file" "$CONFIG_FILE" 0 "val_interactive_config" || _war_rc=$?; if [ "$_war_rc" = 0 ]; then CONFIG_FILE="$TUI_RESULT"; fi ;;
  esac
  if [ "$_war_rc" = 3 ]; then return 3; fi
  return 0
}

wb_try_install() {
  WB_ERR=""
  if [ "$MODE" = "docker" ]; then
    if ! wb_run_validator "val_interactive_dir" "$INSTALL_DIR"; then WB_SEL_ID="dir"; return 1; fi
    if profiles_include "server" && ! wb_run_validator "val_interactive_relay" "$RELAY_ADDRESS"; then WB_SEL_ID="relay"; return 1; fi
    if [ "$DB_TYPE" != "sqlite" ] && profiles_include "updater" && [ "$MYSQL_EXCLUSIVE_SCHEMA" != 1 ]; then
      WB_ERR="$(L "外部数据库启用在线更新时，请先确认「独享此库」" "Confirm Exclusive DB for MySQL/MariaDB + updater")"
      WB_SEL_ID="db_excl"; return 1
    fi
    if [ "$NO_START" != 1 ] && [ "$DOCKER_STATE" = "daemon" ]; then
      WB_ERR="$(L "Docker 服务未启动或无权访问，请启动 Docker/用 sudo 或切换仅写配置" "Docker daemon unreachable; start Docker, use sudo, or pick files only")"
      WB_SEL_ID="startup"; return 1
    fi
    if [ "$NO_START" != 1 ] && [ "$DOCKER_STATE" = "no_compose" ]; then
      WB_ERR="$(L "缺少 Docker Compose v2 插件，请安装插件或切换为仅写配置" "Docker Compose v2 plugin missing; install it or pick files only")"
      WB_SEL_ID="startup"; return 1
    fi
    if [ "$NO_START" != 1 ] && [ "$HAS_DOCKER" != 1 ] && [ "$INSTALL_DOCKER" != 1 ]; then
      if [ "$OS_NAME" = "linux" ] && [ "$(id -u)" = 0 ]; then
        _wti_rc=0; TS_HELP_FN=""; TS_DOCK_FN=""
        if [ "$UI_LANG" = "zh" ]; then _wti_t="未检测到 Docker"; _wti_w=15; else _wti_t="Docker Not Installed"; _wti_w=20; fi
        tui_select "setup" "$_wti_t" "$_wti_w" 1 1 "" "$(L "自动安装 Docker Engine 并启动" "Install Docker Engine (get.docker.com) & start")" "$(L "仅写入配置 (--no-start)" "Write files only (--no-start)")" || _wti_rc=$?
        [ "$_wti_rc" = 0 ] || return 1; if [ "$TUI_RESULT" = 1 ]; then INSTALL_DOCKER=1; else NO_START=1; fi
      else WB_ERR="$(L "本机未安装 Docker，请先安装 Docker 或将「启动方式」切为仅写配置" "Docker is missing; install Docker or set Startup to files only")"; WB_SEL_ID="startup"; return 1
      fi
    fi
  else
    if [ "$OS_NAME" != "linux" ] || [ "$HAS_SYSTEMD" != 1 ]; then WB_ERR="$(L "当前环境不支持 systemd，请将「部署方式」切回 Docker Compose" "systemd unavailable here; switch Mode to Docker Compose")"; WB_SEL_ID="mode"; return 1; fi
    if [ "$(id -u)" != 0 ]; then WB_ERR="$(L "systemd 模式需要 root 权限（请使用 sudo 运行）" "systemd mode requires root (re-run with sudo)")"; WB_SEL_ID="mode"; return 1; fi
    if [ -n "$CONFIG_FILE" ] && ! wb_run_validator "val_interactive_config" "$CONFIG_FILE"; then WB_SEL_ID="config_file"; return 1; fi
  fi
  return 0
}

wb_fallback_loop() {
  while :; do
    wb_render
    printf '  %s: ' "$(L "操作 [i 安装 / b 返回 / q 退出]" "Action [i install / b back / q quit]")" >&3
    IFS= read -r _wfl_a <&4 || return 3
    case "$_wfl_a" in
      i|I|"") if wb_try_install; then return 0; fi ;;
      b|B) if [ "$LANG_SET" != 1 ] || [ "$EXIST_SKIP" = 1 ]; then return 2; fi ;;
      q|Q) return 3 ;;
    esac
  done
}

run_workbench() {
  if [ "$MODE" = "auto" ]; then MODE="docker"; fi
  if [ -z "$WB_SEL_ID" ]; then WB_SEL_ID="mode"; fi
  if [ "$TUI_RAW_READY" != 1 ]; then wb_fallback_loop; return $?; fi

  while :; do
    wb_render
    tui_read_key
    case "$TUI_KEY" in
      UP) wb_move_sel "up" ;;
      DOWN) wb_move_sel "down" ;;
      LEFT) wb_cycle_row "$WB_SEL_ID" "left" || true ;;
      RIGHT) wb_cycle_row "$WB_SEL_ID" "right" || true ;;
      SPACE|TAB)
        if [ "$WB_SEL_ID" = "relay" ] && [ -n "$HOST_IP" ]; then RELAY_ADDRESS="${HOST_IP}:21117"; WB_ERR=""
        elif [ "$WB_SEL_ID" = "proxy" ] && [ -n "$PROXY_SUGGEST" ]; then
          if [ "$PROXY_SUGGEST_KIND" = "tpl" ]; then
            _rwb_rc=0; wb_edit_inline "proxy" "$PROXY_SUGGEST" 0 "val_interactive_proxy" || _rwb_rc=$?
            if [ "$_rwb_rc" = 0 ]; then HTTPS_PROXY_VALUE="$TUI_RESULT"; elif [ "$_rwb_rc" = 3 ]; then return 3; fi
          else HTTPS_PROXY_VALUE="$PROXY_SUGGEST"; WB_ERR=""
          fi
        elif [ "$TUI_KEY" = "SPACE" ]; then wb_cycle_row "$WB_SEL_ID" "right" || true
        fi ;;
      ENTER)
        if [ "$WB_SEL_ID" = "install" ]; then
          if wb_try_install; then return 0; fi
        else
          _rwb_rc=0; wb_activate_row || _rwb_rc=$?
          if [ "$_rwb_rc" = 3 ]; then return 3; fi
        fi ;;
      INSTALL) if wb_try_install; then return 0; fi ;;
      LANG) if [ "$UI_LANG" = "zh" ]; then UI_LANG="en"; else UI_LANG="zh"; fi ;;
      BACK|ESC) if [ "$LANG_SET" != 1 ] || [ "$EXIST_SKIP" = 1 ]; then return 2; fi ;;
      QUIT|EOF) return 3 ;;
    esac
  done
}

exist_ver_help_line() {
  if [ "$EXIST_UPDATE" = 1 ]; then printf '%s%s %s%s' "$C_WARN" "$G_STAR" "$(L "发现新版：v${EXIST_VER} → v${LATEST_VER}" "Update: v${EXIST_VER} -> v${LATEST_VER}")" "$C_RST"
  elif [ "$EXIST_UPDATE" = 2 ]; then printf '%s%s %s%s' "$C_OK" "$G_OK" "$(L "当前 v${EXIST_VER}（已是最新）" "Current v${EXIST_VER} (up to date)")" "$C_RST"
  elif [ -n "$EXIST_VER" ]; then printf '%s%s %s%s' "$C_SOFT" "$G_ON" "$(L "当前 v${EXIST_VER} · 最新：未连上 GitHub" "Cur v${EXIST_VER} · Latest: unreachable")" "$C_RST"
  elif [ -n "$LATEST_VER" ]; then printf '%s%s %s%s' "$C_SOFT" "$G_ON" "$(L "官方最新正式版：v${LATEST_VER}" "Latest release: v${LATEST_VER}")" "$C_RST"
  fi
}

exist_ver_tip_line() {
  if [ -n "$EXIST_VER" ] && [ -z "$LATEST_VER" ]; then
    printf '%s%s %s%s' "$C_WARN" "$G_WARN" "$(L "检新版需代理时，请用 sudo -E sh" "Need proxy? Run with sudo -E sh")" "$C_RST"
  fi
}

exist_load_help() {
  H1=""; H2=""; H3=""; H4=""; H5=""; H6=""; H7=""; H8=""; H9=""
  _elh_reg="$(reg_short_label "$EXIST_REG")"
  if [ "$UI_LANG" = "zh" ]; then
    case "${EXIST_HELP_CTX}:$1" in
      docker:1) H1="${C_OK}一键更新并重启${C_RST}"; H2="拉取最新官方镜像并重建容器，完成后"; H3="自动检查服务是否就绪。"; H4="$(exist_ver_help_line)"; H5="${C_OK}● 完整保留现有 .env 与 ./data 数据${C_RST}"; H6="● 不会改动你手动调整过的配置"; H8="${C_MUTED}源：${_elh_reg} · 组件：$(wb_clip "${EXIST_PROFILES:-无}" 14)${C_RST}"; H9="$(exist_ver_tip_line)" ;;
      docker:2) H1="${C_CYAN}查看运行状态与日志${C_RST}"; H2="输出实例信息卡、容器状态与最近"; H3="25 行日志，方便排查问题。"; H5="${C_OK}● 只读操作，不重启也不修改服务${C_RST}"; H7="${C_MUTED}目录：$(wb_clip "$EXIST_DIR" 30)${C_RST}"; H8="${C_MUTED}地址：http://${HOST_IP:-127.0.0.1}:${EXIST_PORT}${C_RST}" ;;
      docker:3) H1="${C_PRI}重启全部服务${C_RST}"; H2="重启当前实例所有容器，并检查"; H3="${EXIST_PORT} 端口健康状态是否正常。"; H5="${C_MUTED}改过 .env 后请选「一键更新并重启」。${C_RST}" ;;
      docker:4) H1="${C_CYAN}全新安装到其他目录${C_RST}"; H2="保留当前实例不动，换一个全新目录"; H3="进入部署配置向导。"; H5="${C_WARN}! 注意${C_RST} 21114 端口已被占用，在配置页"; H6="  修改「访问端口」即可多实例并存。" ;;
      docker:5) H1="${C_ERR}安全卸载当前实例${C_RST}"; H2="进入卸载确认菜单，支持两种方式："; H4="${C_OK}● 仅停删容器：保留 .env 与 ./data${C_RST}"; H5="${C_ERR}● 彻底删除：移除容器、卷与目录${C_RST}"; H6="  （需手动输入 DELETE 二次确认）"; H8="${C_MUTED}默认绝不直接删除你的数据。${C_RST}" ;;
      docker:6|docker_incomplete:4|systemd:5) H1="${C_MUTED}退出向导${C_RST}"; H2="直接退出，不对本机做任何改动。" ;;
      docker_incomplete:1) H1="${C_OK}直接拉取镜像并启动${C_RST}"; H2="复用当前目录已生成的配置文件，"; H3="直接拉取镜像并启动服务。"; H5="适合「仅写配置」或上次拉取中断后"; H6="继续完成启动。" ;;
      docker_incomplete:2) H1="${C_WARN}清理残留并重新配置${C_RST}"; H2="当前无运行容器且数据目录为空，"; H3="可安全清理残留文件后重新配置。"; H5="${C_OK}● 仅删 compose/.env/.env.example${C_RST}"; H6="● 不删其他文件，清完直进配置页" ;;
      docker_incomplete:3) H1="${C_CYAN}全新安装到其他目录${C_RST}"; H2="保留当前目录不动，换一个全新目录"; H3="重新进入部署配置向导。" ;;
      systemd:1) H1="${C_CYAN}查看系统服务状态与日志${C_RST}"; H2="检查 backend / web / updater 服务"; H3="运行状态，并展示最近 25 条日志。"; H4="$(exist_ver_help_line)"; H5="${C_OK}● 只读操作，不影响线上运行。${C_RST}" ;;
      systemd:2) H1="${C_PRI}重启系统服务${C_RST}"; H2="重启本机已安装的 rustdesk-console"; H3="系统服务并检测 21114 健康状态。" ;;
      systemd:3) H1="${C_OK}更新与故障恢复指引${C_RST}"; H2="原生部署请优先在网页后台「设置 ->"; H3="系统更新」升级，支持自动备份回滚。"; H4="$(exist_ver_help_line)"; H6="故障恢复：rustdesk-console-recover" ;;
      systemd:4) H1="${C_CYAN}另装 Docker 到新目录${C_RST}"; H2="保留现有 systemd 部署，换新目录用"; H3="Docker Compose 独立部署一套。"; H5="${C_WARN}! 注意${C_RST} 21114 端口已被占用，在配置页"; H6="  修改「访问端口」即可并存。" ;;
      uninstall:1) H1="${C_OK}仅停删容器（推荐）${C_RST}"; H2="停止并移除容器与网络，完整保留"; H3="配置和所有数据。"; H5="${C_OK}● 保留 .env、compose 与 ./data${C_RST}"; H6="● 随时可 docker compose up -d 恢复" ;;
      uninstall:2) H1="${C_ERR}彻底卸载并删除目录${C_RST}"; H2="永久移除容器、数据卷与整个安装"; H3="目录（包含数据库、密钥和备份）。"; H5="${C_WARN}! 高危操作：需手动输入 DELETE${C_RST}"; H6="  确认，确认前不会删任何文件。" ;;
      uninstall:3) H1="${C_MUTED}取消返回${C_RST}"; H2="返回管理菜单，不做任何改动。" ;;
    esac
  else
    case "${EXIST_HELP_CTX}:$1" in
      docker:1) H1="${C_OK}Update & Restart${C_RST}"; H2="Pull latest official images, recreate"; H3="containers, and verify health."; H4="$(exist_ver_help_line)"; H5="${C_OK}● Keeps .env and ./data untouched${C_RST}"; H6="● Preserves your manual config edits"; H8="${C_MUTED}Reg: $(wb_clip "$_elh_reg" 11) · Prof: $(wb_clip "${EXIST_PROFILES:-none}" 14)${C_RST}"; H9="$(exist_ver_tip_line)" ;;
      docker:2) H1="${C_CYAN}Status & Recent Logs${C_RST}"; H2="Show summary card, container status,"; H3="and last 25 log lines."; H5="${C_OK}● Read-only; makes no changes.${C_RST}"; H7="${C_MUTED}Dir: $(wb_clip "$EXIST_DIR" 30)${C_RST}"; H8="${C_MUTED}URL: http://${HOST_IP:-127.0.0.1}:${EXIST_PORT}${C_RST}" ;;
      docker:3) H1="${C_PRI}Restart Services${C_RST}"; H2="Restart all containers and probe"; H3="port ${EXIST_PORT} health readiness."; H5="${C_MUTED}Use Update to apply .env changes.${C_RST}" ;;
      docker:4) H1="${C_CYAN}Install to New Directory${C_RST}"; H2="Keep this deployment untouched and"; H3="configure a fresh directory."; H5="${C_WARN}! Note${C_RST} Port 21114 is in use; change"; H6="  Web Port in setup to coexist." ;;
      docker:5) H1="${C_ERR}Uninstall Instance${C_RST}"; H2="Choose how to remove this instance:"; H4="${C_OK}● Keep data: remove containers only${C_RST}"; H5="${C_ERR}● Full wipe: delete containers & dir${C_RST}"; H6="  (requires typing DELETE to confirm)" ;;
      docker:6|docker_incomplete:4|systemd:5) H1="${C_MUTED}Quit Installer${C_RST}"; H2="Exit cleanly without making changes." ;;
      docker_incomplete:1) H1="${C_OK}Pull Images & Start${C_RST}"; H2="Reuse existing compose & .env files"; H3="to pull images and start containers."; H5="Ideal after files-only or a failed pull." ;;
      docker_incomplete:2) H1="${C_WARN}Clean & Reconfigure${C_RST}"; H2="No containers or data exist yet; safe"; H3="to clear residual files and reconfigure."; H5="${C_OK}● Removes compose/.env/.env.example${C_RST}"; H6="● Never deletes unrelated files" ;;
      docker_incomplete:3) H1="${C_CYAN}Install to New Directory${C_RST}"; H2="Keep this folder untouched and open"; H3="setup targeting a different directory." ;;
      systemd:1) H1="${C_CYAN}Service Status & Logs${C_RST}"; H2="Inspect backend / web / updater units"; H3="and view recent journald logs."; H4="$(exist_ver_help_line)"; H5="${C_OK}● Read-only; makes no changes.${C_RST}" ;;
      systemd:2) H1="${C_PRI}Restart Services${C_RST}"; H2="Restart installed rustdesk-console"; H3="systemd units and check health." ;;
      systemd:3) H1="${C_OK}Update & Recovery Guide${C_RST}"; H2="Upgrade via WebUI Settings -> System"; H3="Update (automatic backup & rollback)."; H4="$(exist_ver_help_line)"; H6="Recovery: rustdesk-console-recover" ;;
      systemd:4) H1="${C_CYAN}Install Docker (New Dir)${C_RST}"; H2="Keep systemd intact and set up a"; H3="separate Docker Compose instance."; H5="${C_WARN}! Note${C_RST} Port 21114 is in use; change"; H6="  Web Port in setup to coexist." ;;
      uninstall:1) H1="${C_OK}Remove Containers (Keep Data)${C_RST}"; H2="Stop and remove containers while"; H3="keeping .env and ./data intact."; H5="${C_OK}● Restart anytime with compose up -d${C_RST}" ;;
      uninstall:2) H1="${C_ERR}Full Wipe (ERASES ALL DATA)${C_RST}"; H2="Permanently delete containers,"; H3="volumes, and the entire directory."; H5="${C_WARN}! Requires typing DELETE to confirm.${C_RST}" ;;
      uninstall:3) H1="${C_MUTED}Cancel & Go Back${C_RST}"; H2="Return to menu with no changes." ;;
    esac
  fi
}

exist_render_dock() {
  if [ "$UI_LANG" = "zh" ]; then tui_panel_top "$G_STAR" "已检测实例" 10; else tui_panel_top "$G_STAR" "Detected Instance" 17; fi
  _erd_vc=""
  if [ "$EXIST_UPDATE" = 1 ]; then _erd_vc=" ${C_WARN}[ v${EXIST_VER}→v${LATEST_VER} ]${C_RST}"
  elif [ -n "$EXIST_VER" ]; then _erd_vc=" ${C_CH_V} v${EXIST_VER} ${C_RST}"
  fi
  if [ "$EXIST_KIND" = "systemd" ]; then
    _erd_st="${C_CH_G} $(L "运行中" "Active") ${EXIST_RUNNING}/${EXIST_TOTAL} ${C_RST}"
    if [ "$EXIST_RUNNING" -eq 0 ]; then _erd_st="${C_WARN}[ $(L "未运行" "Stopped") ]${C_RST}"; fi
    _erd_p1="${C_CH_B} Linux systemd ${C_RST} ${C_CH_S} $(wb_clip "$EXIST_DIR" 20) ${C_RST}${_erd_vc} ${_erd_st}"
    if [ "$EXIST_UPDATE" = 1 ]; then _erd_p2="${C_WARN}${G_STAR} $(L "发现新版本 v${LATEST_VER}（当前 v${EXIST_VER}）— 请在 WebUI 系统更新升级" "Update available: v${EXIST_VER} -> v${LATEST_VER} — upgrade via WebUI")${C_RST}"
    elif [ "$EXIST_UPDATE" = 2 ]; then _erd_p2="${C_OK}${G_OK} $(L "当前 v${EXIST_VER}（已是最新 · Linux systemd）" "Current v${EXIST_VER} (up to date · systemd)")${C_RST}"
    else _erd_p2="${C_OK}${G_OK} $(L "检测到已部署的原生 Linux systemd 实例" "Existing native Linux systemd installation detected")${C_RST}"
    fi
  elif [ "$EXIST_KIND" = "docker_incomplete" ]; then
    _erd_p1="${C_CH_B} Docker Compose ${C_RST} ${C_CH_S} $(wb_clip "$EXIST_DIR" 26) ${C_RST} ${C_WARN}[ $(L "未启动/未完成" "Unstarted") ]${C_RST}"
    _erd_p2="${C_WARN}${G_WARN} $(L "检测到未启动或上次中断的安装残留（无运行容器且 data 为空）" "Unstarted or incomplete installation detected (no containers or data)")${C_RST}"
  else
    if [ "$DOCKER_STATE" = "missing" ]; then _erd_st="${C_WARN}[ $(L "Docker未安装" "No Docker") ]${C_RST}"
    elif [ "$DOCKER_STATE" = "daemon" ]; then _erd_st="${C_WARN}[ $(L "Docker未启动" "Stopped") ]${C_RST}"
    elif [ "$DOCKER_STATE" = "no_compose" ]; then _erd_st="${C_WARN}[ $(L "缺Compose v2" "NoCompose") ]${C_RST}"
    elif [ "$EXIST_RUNNING" -gt 0 ]; then _erd_st="${C_CH_G} $(L "运行中" "Running") ${EXIST_RUNNING}/${EXIST_TOTAL} ${C_RST}"
    else _erd_st="${C_WARN}[ $(L "已停止" "Stopped") ${EXIST_RUNNING}/${EXIST_TOTAL} ]${C_RST}"
    fi
    _erd_p1="${C_CH_B} Docker Compose ${C_RST} ${C_CH_S} $(wb_clip "$EXIST_DIR" 20) ${C_RST}${_erd_vc} ${_erd_st}"
    if [ "$EXIST_UPDATE" = 1 ]; then _erd_p2="${C_WARN}${G_STAR} $(L "发现新版本 v${LATEST_VER}（当前 v${EXIST_VER}）— 选「一键更新并重启」升级" "Update available: v${EXIST_VER} -> v${LATEST_VER} — pick Update & Restart")${C_RST}"
    elif [ "$EXIST_UPDATE" = 2 ]; then _erd_p2="${C_OK}${G_OK} $(L "当前 v${EXIST_VER}（已是最新）— 保留 .env 与 ./data" "Current v${EXIST_VER} (up to date) — .env & ./data preserved")${C_RST}"
    elif [ -n "$EXIST_VER" ]; then _erd_p2="${C_OK}${G_OK} $(L "当前 v${EXIST_VER} · 未连上 GitHub（代理可用 sudo -E sh）" "Current v${EXIST_VER} · GitHub unreachable (proxy: sudo -E sh)")${C_RST}"
    else _erd_p2="${C_OK}${G_OK} $(L "已检测到现有部署 — 默认保留 .env 与 ./data 数据" "Existing deployment detected — .env & ./data are preserved")${C_RST}"
    fi
  fi
  printf '  %s%s%s  %s' "$C_BDR" "$G_VL" "$C_RST" "$_erd_p1"; tui_rb "$C_BDR"
  printf '  %s%s%s  %s' "$C_BDR" "$G_VL" "$C_RST" "$_erd_p2"; tui_rb "$C_BDR"
  tui_rule_line "$C_BDR" "$G_BL" "$G_BR"
}

exist_print_summary_card() {
  _eps_ver="${EXIST_VER:+v$EXIST_VER}"; _eps_ver="${_eps_ver:-$(L "未知" "unknown")}"
  if [ "$EXIST_UPDATE" = 1 ]; then _eps_ver="${_eps_ver} -> v${LATEST_VER} $(L "（有新版本）" "(update available)")"
  elif [ "$EXIST_UPDATE" = 2 ]; then _eps_ver="${_eps_ver} $(L "（最新正式版）" "(latest)")"
  fi
  printf '\n  %s%s%s%s\n  %s%s%s  %s%s %s%s\n  %s%s%s%s\n' \
    "$C_PRI" "$G_TL" "$UI_RULE" "$C_RST" "$C_PRI" "$G_VL" "$C_RST" "$C_CYAN" "$G_DIAM" \
    "$(L "已部署实例概览" "Installed Instance Overview")" "$C_RST" "$C_PRI" "$G_ML" "$UI_RULE" "$C_RST"
  tui_kv_line "$C_PRI" "安装目录" "Install dir" "$C_SOFT" "$EXIST_DIR"
  if [ -n "$EXIST_PROJECT" ]; then tui_kv_line "$C_PRI" "编排项目" "Project" "$C_WHITE" "$EXIST_PROJECT ($EXIST_FILE)"; fi
  tui_kv_line "$C_PRI" "当前版本" "Version" "$C_CYAN" "$_eps_ver"
  tui_kv_line "$C_PRI" "镜像仓库" "Registry" "$C_WHITE" "$(reg_short_label "$EXIST_REG")"
  tui_kv_line "$C_PRI" "启用组件" "Profiles" "$C_OK" "${EXIST_PROFILES:-$(L "仅控制台 (backend + web)" "console only (backend + web)")}"
  tui_kv_line "$C_PRI" "访问地址" "WebUI URL" "$C_CYAN" "http://${HOST_IP:-<host>}:${EXIST_PORT}"
  printf '  %s%s%s%s\n\n' "$C_PRI" "$G_BL" "$UI_RULE" "$C_RST"
}

read_tty_line() {
  if ( : </dev/tty ) 2>/dev/null; then IFS= read -r TUI_RESULT </dev/tty || TUI_RESULT=""
  else IFS= read -r TUI_RESULT || TUI_RESULT=""
  fi
}

exist_pause() {
  printf '\n  %s%s%s ' "$C_CYAN" "$(L "按 Enter 返回管理菜单，输入 q 退出：" "Press Enter for menu, or q to quit:")" "$C_RST"
  read_tty_line
  case "$TUI_RESULT" in q|Q) exit 0 ;; esac
}

exist_refresh_state() {
  _ers_prev="$EXIST_DIR"
  detect_docker_state; detect_existing_install
  if [ -z "$EXIST_KIND" ] && [ -n "$_ers_prev" ] && is_docker_install_dir "$_ers_prev"; then classify_docker_dir "$_ers_prev"; fi
  if [ -n "$EXIST_KIND" ]; then detect_version_status 1; fi
}

exist_finish_action() { exist_pause; tui_enter; exist_refresh_state; }

exist_clean_residual() {
  rm -f "$EXIST_DIR/docker-compose.yml" "$EXIST_DIR/docker-compose.yaml" "$EXIST_DIR/compose.yml" "$EXIST_DIR/compose.yaml" "$EXIST_DIR/.env" "$EXIST_DIR/.env.example"
  rmdir "$EXIST_DIR/data" 2>/dev/null || true
  rmdir "$EXIST_DIR" 2>/dev/null || true
  INSTALL_DIR="$EXIST_DIR"; EXIST_KIND=""; EXIST_SKIP=0; WB_SEL_ID="registry"
}

exist_uninstall_docker() {
  _eud_cur=1
  while :; do
    [ -n "$EXIST_KIND" ] || return 0
    EXIST_HELP_CTX="uninstall"; TS_HELP_FN="exist_load_help"; TS_DOCK_FN="exist_render_dock"
    if [ "$UI_LANG" = "zh" ]; then _eud_t="安全卸载"; _eud_w=8; else _eud_t="Uninstall"; _eud_w=9; fi
    _eud_rc=0
    tui_select "manage" "$_eud_t" "$_eud_w" "$_eud_cur" 1 "" \
      "$(L "仅停删容器（保留数据）" "Remove Containers (Keep Data)")" \
      "$(L "彻底删除（清空全部数据）" "Full Wipe (ERASES ALL DATA)")" \
      "$(L "取消返回" "Cancel & Go Back")" || _eud_rc=$?
    TS_HELP_FN=""; TS_DOCK_FN=""
    if [ "$_eud_rc" = 4 ]; then _eud_cur="$TUI_RESULT"; if [ "$UI_LANG" = "zh" ]; then UI_LANG="en"; else UI_LANG="zh"; fi; continue; fi
    if [ "$_eud_rc" = 5 ]; then _eud_cur="$TUI_RESULT"; exist_refresh_state; continue; fi
    [ "$_eud_rc" = 0 ] || return 0
    case "$TUI_RESULT" in
      1)
        tui_leave
        if [ "$DOCKER_STATE" = "ready" ] && [ -n "$EXIST_FILE" ]; then
          log_info "$(L "正在停止并移除容器（保留 .env 与 ./data）..." "Stopping and removing containers (keeping .env & ./data)...")"
          exist_compose down || log_err "$(L "docker compose down 执行失败。" "docker compose down failed.")"
        else log_err "$(L "Docker 不可达或缺少 Compose 编排文件。" "Docker is unavailable or Compose file is missing.")"
        fi
        exist_finish_action; return 0 ;;
      2)
        tui_leave
        if [ -L "$EXIST_DIR" ] || [ ! -d "$EXIST_DIR" ]; then
          log_err "$(L "拒绝删除符号链接或非目录路径：$EXIST_DIR" "Refusing to delete symlink or non-directory: $EXIST_DIR")"; exist_finish_action; return 0
        fi
        _eud_real="$(CDPATH='' cd -- "$EXIST_DIR" && pwd -P)"
        _eud_prot=0
        case "$_eud_real" in
          "/"|"${HOME:-}"|"/opt"|"/usr"|"/etc"|"/var"|"/var/tmp"|"/tmp"|"/root"|"/srv"|"/home"|"/Users") _eud_prot=1 ;;
          /home/*/*|/Users/*/*) ;;
          /home/*|/Users/*) _eud_prot=1 ;;
        esac
        if [ "$_eud_prot" = 1 ]; then
          log_err "$(L "拒绝删除受保护的系统或主目录：$_eud_real" "Refusing to delete protected directory: $_eud_real")"; exist_finish_action; return 0
        fi
        if [ -e "$_eud_real/.git" ]; then
          log_err "$(L "检测到 .git 仓库，拒绝整目录删除：$_eud_real" "Refusing to delete git repository: $_eud_real")"; exist_finish_action; return 0
        fi
        if [ "$EXIST_HAS_EXTRA" = 1 ]; then
          log_err "$(L "目录内存在非 Console 文件，拒绝整目录删除（请选仅停删容器或手动清理）：$_eud_real" "Directory contains unrelated files; refusing full wipe (use Keep Data or clean manually): $_eud_real")"; exist_finish_action; return 0
        fi
        printf '\n  %s%s %s%s\n' "$C_ERR" "$G_WARN" "$(L "高危操作：将永久移除容器、数据卷并删除整个目录：$_eud_real" "DANGER: Permanently removes containers, volumes, and directory: $_eud_real")" "$C_RST"
        printf '  %s' "$(L "请输入 DELETE 确认删除（其他内容取消）：" "Type DELETE to confirm (anything else cancels): ")"
        read_tty_line; _eud_cf="$TUI_RESULT"
        if [ "$_eud_cf" = "DELETE" ]; then
          if dir_has_extra_files "$_eud_real"; then
            log_err "$(L "确认后检测到目录内存在非 Console 文件，已取消删除：$_eud_real" "Unrelated files found on re-scan; cancelling wipe before touching containers or files: $_eud_real")"; exist_finish_action; return 0
          fi
          if [ -z "$EXIST_FILE" ]; then
            log_err "$(L "缺少 Compose 编排文件，无法确认容器与数据卷已清理；请先手动停止并移除容器后再删除目录：$_eud_real" "Compose file is missing, so container/volume teardown cannot be confirmed; stop and remove containers manually before deleting: $_eud_real")"; exist_finish_action; return 0
          fi
          if [ "$DOCKER_STATE" != "ready" ]; then
            log_err "$(L "Docker 不可用，无法确认容器与卷已移除；已保留文件供稍后重试：$_eud_real" "Docker is unavailable, so container teardown cannot be confirmed; preserving files to retry later: $_eud_real")"; exist_finish_action; return 0
          fi
          if ! exist_compose down -v --remove-orphans; then
            log_err "$(L "容器或数据卷卸载失败；已保留目录以便排查后重试：$_eud_real" "Container/volume teardown failed; preserving deployment files so you can retry: $_eud_real")"; exist_finish_action; return 0
          fi
          if ! rm -rf "$_eud_real" || [ -e "$_eud_real" ]; then
            log_err "$(L "删除目录失败，请检查权限后手动清理：$_eud_real" "Failed to remove directory; check permissions and clean up manually: $_eud_real")"; exist_finish_action; return 0
          fi
          log_ok "$(L "已彻底卸载并删除：$_eud_real" "Uninstalled and removed: $_eud_real")"
          exit 0
        fi
        log_info "$(L "已取消删除。" "Deletion cancelled.")"; exist_finish_action; return 0 ;;
      3) return 0 ;;
    esac
  done
}

run_existing_manager() {
  _em_cur=1; _em_back=0; if [ "$LANG_SET" != 1 ]; then _em_back=1; fi
  while :; do
    [ -n "$EXIST_KIND" ] || return 0
    EXIST_HELP_CTX="$EXIST_KIND"; TS_HELP_FN="exist_load_help"; TS_DOCK_FN="exist_render_dock"
    _em_rc=0
    case "$EXIST_KIND" in
      docker)
        if [ "$UI_LANG" = "zh" ]; then _em_t="已有安装管理"; _em_w=12; else _em_t="Manage Install"; _em_w=14; fi
        _em_u1="$(L "一键更新并重启" "Update & Restart")"
        if [ "$EXIST_UPDATE" = 1 ]; then _em_u1="$(L "一键更新并重启 ✦新版" "Update & Restart [NEW]")"; fi
        tui_select "manage" "$_em_t" "$_em_w" "$_em_cur" "$_em_back" "" \
          "$_em_u1" \
          "$(L "查看状态与日志" "Status & Logs")" \
          "$(L "重启全部服务" "Restart Services")" \
          "$(L "全新安装到其他目录" "Install to New Directory")" \
          "$(L "安全卸载实例" "Uninstall Instance")" \
          "$(L "退出" "Quit")" || _em_rc=$? ;;
      docker_incomplete)
        if [ "$UI_LANG" = "zh" ]; then _em_t="未完成安装"; _em_w=10; else _em_t="Unstarted Setup"; _em_w=15; fi
        tui_select "manage" "$_em_t" "$_em_w" "$_em_cur" "$_em_back" "" \
          "$(L "直接拉取镜像并启动" "Pull Images & Start")" \
          "$(L "清理残留并重新配置" "Clean & Reconfigure")" \
          "$(L "全新安装到其他目录" "Install to New Directory")" \
          "$(L "退出" "Quit")" || _em_rc=$? ;;
      systemd)
        if [ "$UI_LANG" = "zh" ]; then _em_t="已有安装管理"; _em_w=12; else _em_t="Manage Systemd"; _em_w=14; fi
        _em_s3="$(L "更新与故障恢复指引" "Update & Recovery Guide")"
        if [ "$EXIST_UPDATE" = 1 ]; then _em_s3="$(L "更新与恢复指引 ✦新版" "Update & Recovery [NEW]")"; fi
        tui_select "manage" "$_em_t" "$_em_w" "$_em_cur" "$_em_back" "" \
          "$(L "查看服务状态与日志" "Service Status & Logs")" \
          "$(L "重启系统服务" "Restart Services")" \
          "$_em_s3" \
          "$(L "另装 Docker 到新目录" "Install Docker (New Dir)")" \
          "$(L "退出" "Quit")" || _em_rc=$? ;;
    esac
    TS_HELP_FN=""; TS_DOCK_FN=""
    if [ "$_em_rc" = 4 ]; then _em_cur="$TUI_RESULT"; if [ "$UI_LANG" = "zh" ]; then UI_LANG="en"; else UI_LANG="zh"; fi; continue; fi
    if [ "$_em_rc" = 5 ]; then _em_cur="$TUI_RESULT"; exist_refresh_state; continue; fi
    if [ "$_em_rc" = 2 ]; then return 2; fi
    if [ "$_em_rc" != 0 ]; then return 3; fi
    _em_cur="$TUI_RESULT"
    case "${EXIST_KIND}:${TUI_RESULT}" in
      docker:1|docker_incomplete:1)
        tui_leave
        if [ "$DOCKER_STATE" != "ready" ]; then
          log_err "$(L "Docker 未就绪，请先启动 Docker 服务或使用 sudo 运行。" "Docker is not ready; start Docker or re-run with sudo.")"
        elif [ -z "$EXIST_FILE" ]; then
          log_err "$(L "缺少 Compose 编排文件，请选「清理残留并重新配置」。" "Missing Compose file; choose Clean & Reconfigure.")"
        else
          _em_old_ver="$EXIST_VER"
          check_disk_space "$EXIST_DIR"
          log_info "$(L "正在拉取最新镜像并启动 ($EXIST_DIR)..." "Pulling latest images and starting ($EXIST_DIR)...")"
          if exist_compose pull && exist_compose up -d; then
            exist_detect_web_endpoint
            if wait_for_docker_health "$EXIST_PORT" "$EXIST_HOST"; then
              exist_refresh_state
              if [ -n "$_em_old_ver" ] && [ -n "$EXIST_VER" ] && [ "$_em_old_ver" != "$EXIST_VER" ]; then
                log_ok "$(L "升级完成：v${_em_old_ver} → v${EXIST_VER}！" "Upgraded: v${_em_old_ver} -> v${EXIST_VER}!")"
              elif [ -n "$EXIST_VER" ]; then
                log_ok "$(L "实例更新并启动完成（当前 v${EXIST_VER}）！" "Instance updated and running (v${EXIST_VER})!")"
              else
                log_ok "$(L "实例更新并启动完成！" "Instance updated and running!")"
              fi
            else
              log_warn "$(L "容器已启动，但健康检查超时；以下为近期日志：" "Containers started, but health check timed out; recent logs:")"
              (exist_compose ps && exist_compose logs --tail=15) || true
            fi
          else log_err "$(L "拉取镜像或启动容器失败，请检查网络、镜像源与端口占用。" "Image pull or container startup failed; check network, registry, and ports.")"
          fi
        fi
        exist_finish_action ;;
      docker:2)
        tui_leave
        exist_print_summary_card
        if [ "$DOCKER_STATE" = "ready" ] && [ -n "$EXIST_FILE" ]; then
          (exist_compose ps && printf '\n--- %s ---\n' "$(L "最近 25 行日志" "Last 25 log lines")" && exist_compose logs --tail=25) || true
        else log_err "$(L "Docker 不可达或缺少 Compose 编排文件。" "Docker unavailable or Compose file missing.")"
        fi
        exist_finish_action ;;
      docker:3)
        tui_leave
        if [ "$DOCKER_STATE" = "ready" ] && [ -n "$EXIST_FILE" ]; then
          log_info "$(L "正在重启服务 ($EXIST_DIR)..." "Restarting services ($EXIST_DIR)...")"
          if exist_compose restart; then
            exist_detect_web_endpoint
            if wait_for_docker_health "$EXIST_PORT" "$EXIST_HOST"; then log_ok "$(L "服务重启完成！" "Services restarted!")"
            else log_warn "$(L "健康检查超时；以下为近期日志：" "Health check timed out; recent logs:")"; exist_compose logs --tail=15 || true
            fi
          else log_err "$(L "重启失败。" "Restart failed.")"
          fi
        else log_err "$(L "Docker 不可达或缺少 Compose 编排文件。" "Docker unavailable or Compose file missing.")"
        fi
        exist_finish_action ;;
      docker:5) exist_uninstall_docker; if [ -z "$EXIST_KIND" ]; then return 0; fi ;;
      docker_incomplete:2) exist_clean_residual; return 0 ;;
      docker:4|docker_incomplete:3|systemd:4)
        EXIST_SKIP=1; MODE="docker"
        _em_ep="${EXIST_PROJECT:-$(compose_project_name_for_dir "$EXIST_DIR")}"
        if [ "$INSTALL_DIR" = "$EXIST_DIR" ] || { [ -n "$_em_ep" ] && [ "$(compose_project_name_for_dir "$INSTALL_DIR")" = "$_em_ep" ]; }; then
          INSTALL_DIR="${INSTALL_DIR}-2"
        fi
        WB_SEL_ID="dir"; return 0 ;;
      systemd:1)
        tui_leave
        if [ "$HAS_SYSTEMD" = 1 ]; then
          systemctl status --no-pager rustdesk-console-backend rustdesk-console-web rustdesk-console-updater 2>&1 || true
          printf '\n--- %s ---\n' "$(L "最近 25 条日志" "Last 25 journal lines")"
          journalctl -u rustdesk-console-backend -u rustdesk-console-web -n 25 --no-pager 2>&1 || true
        else log_warn "$(L "当前环境无法调用 systemctl。" "systemctl is not available here.")"
        fi
        exist_finish_action ;;
      systemd:2)
        tui_leave
        if [ "$HAS_SYSTEMD" = 1 ] && [ "$(id -u)" = 0 ]; then
          log_info "$(L "正在重启 rustdesk-console systemd 服务..." "Restarting rustdesk-console systemd services...")"
          for _em_u in rustdesk-console-backend rustdesk-console-web rustdesk-console-updater; do
            [ -e "/etc/systemd/system/${_em_u}.service" ] && systemctl restart "${_em_u}.service" || true
          done
          wait_for_docker_health || log_warn "$(L "21114 健康检查未在超时内就绪。" "Port 21114 health check did not become ready in time.")"
        else log_err "$(L "重启 systemd 服务需要 root 权限（sudo）。" "Restarting systemd services requires root (sudo).")"
        fi
        exist_finish_action ;;
      systemd:3)
        tui_leave
        printf '\n  %s%s%s\n' "$C_CYAN" "$(L "Linux systemd 更新与故障恢复指引：" "Linux systemd Update & Recovery Guide:")" "$C_RST"
        printf '  1. %s\n' "$(L "升级版本：打开 WebUI -> 设置 -> 系统更新，支持自动备份与失败回滚。" "Upgrade: open WebUI -> Settings -> System Update (automatic backup & rollback).")"
        printf '  2. %s\n' "$(L "故障恢复：sudo /usr/local/sbin/rustdesk-console-recover <job-uuid>" "Recovery: sudo /usr/local/sbin/rustdesk-console-recover <job-uuid>")"
        printf '  3. %s\n' "$(L "配置文件：/etc/rustdesk-console/backend.env（修改后重启对应服务生效）。" "Config: /etc/rustdesk-console/backend.env (restart units after edits).")"
        exist_finish_action ;;
      docker:6|docker_incomplete:4|systemd:5) return 3 ;;
    esac
  done
}

wiz_abort() { tui_leave; log_info "$(L "已取消安装。" "Installation cancelled.")"; exit 0; }

run_interactive_wizard() {
  detect_existing_install
  if [ -n "$EXIST_KIND" ]; then detect_version_status 1; detect_proxy_suggest; fi
  tui_enter
  _w_scr="lang"
  if [ "$LANG_SET" = 1 ]; then
    if [ -n "$EXIST_KIND" ]; then _w_scr="manage"; else _w_scr="wb"; fi
  fi
  while :; do
    _w_rc=0
    case "$_w_scr" in
      lang)
        _wl_def=1; if [ "$UI_LANG" = "zh" ]; then _wl_def=2; fi
        TS_HELP_FN=""; TS_DOCK_FN=""
        tui_select "lang" "Select Language" 15 "$_wl_def" 0 "" "English" "简体中文" || _w_rc=$?
        if [ "$_w_rc" = 0 ]; then
          if [ "$TUI_RESULT" = 2 ]; then UI_LANG="zh"; else UI_LANG="en"; fi
          if [ -n "$EXIST_KIND" ] && [ "$EXIST_SKIP" != 1 ]; then _w_scr="manage"; else _w_scr="wb"; fi
        else wiz_abort
        fi ;;
      manage)
        run_existing_manager || _w_rc=$?
        if [ "$_w_rc" = 0 ]; then _w_scr="wb"
        elif [ "$_w_rc" = 2 ]; then _w_scr="lang"
        else wiz_abort
        fi ;;
      wb)
        run_workbench || _w_rc=$?
        if [ "$_w_rc" = 0 ]; then break
        elif [ "$_w_rc" = 2 ]; then
          if [ "$EXIST_SKIP" = 1 ] && [ -n "$EXIST_KIND" ]; then EXIST_SKIP=0; _w_scr="manage"
          else _w_scr="lang"
          fi
        else wiz_abort
        fi ;;
    esac
  done
  tui_leave
  if [ "$USE_COLOR" = 1 ]; then printf '\n'; tui_topbar "setup" 0; printf '\n'; fi
}

# --- Official Verified Download & Release Verification ---

check_docker_download_url() {
  case "$1" in https://raw.githubusercontent.com/"$REPO"/*|https://get.docker.com|https://get.docker.com/*) ;;
    *) die "Refusing download URL outside official allowlist: $1" ;; esac
}

fetch_fail_hint() {
  die "$1 ($(L "若配合 sudo 使用代理，请改用 sudo --preserve-env=HTTPS_PROXY,HTTP_PROXY,NO_PROXY sh" "if using a proxy with sudo, pass sudo --preserve-env=HTTPS_PROXY,HTTP_PROXY,NO_PROXY sh"))"
}

check_downloaded_size() {
  _cds_b="$(wc -c < "$1" 2>/dev/null | tr -d '[:space:]' || printf '0')"
  if [ "$_cds_b" -gt "$2" ]; then rm -f "$1"; die "Downloaded file exceeded ${2}-byte safety limit."; fi
}

fetch_https() {
  check_docker_download_url "$1"
  if command -v curl >/dev/null 2>&1; then
    _fh_eff="$(curl --proto =https --proto-redir =https --tlsv1.2 --max-redirs 5 --max-filesize 2097152 -fsSL \
      --connect-timeout 20 --max-time 300 -A "$INSTALLER_UA" -w '%{url_effective}' -o "$2" "$1")" || fetch_fail_hint "Failed to download: $1"
    if [ -n "$_fh_eff" ]; then check_docker_download_url "$_fh_eff"; fi
    check_downloaded_size "$2" 2097152; return 0
  fi
  if command -v wget >/dev/null 2>&1 && wget --help 2>&1 | grep -q -- '--https-only'; then
    wget --https-only --secure-protocol=TLSv1_2 --max-redirect=0 -q -T 30 -U "$INSTALLER_UA" -O "$2" "$1" || fetch_fail_hint "Failed to download: $1"
    check_downloaded_size "$2" 2097152; return 0
  fi
  if command -v python3 >/dev/null 2>&1; then fetch_python_https "$1" "$2" 2097152 "raw.githubusercontent.com,get.docker.com" && return 0; fi
  die "Either 'curl', GNU 'wget' (with --https-only), or 'python3' is required for verified HTTPS downloads."
}

fetch_python_https() { run_py_helper fetch "$@"; }
verify_systemd_manifest() { run_py_helper verify "$@"; }
extract_verified_installer() { run_py_helper extract "$@"; }

run_py_helper() {
  python3 - "$@" <<'PY'
import hashlib, json, pathlib, re, shutil, ssl, sys, tarfile, urllib.parse, urllib.request

SEMVER = r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)'
cmd = sys.argv[1]

def check_url(u, hosts):
    p = urllib.parse.urlsplit(u)
    if p.scheme != 'https' or p.hostname not in hosts or p.port not in (None, 443) or p.username is not None or p.password is not None:
        raise SystemExit(f'Refusing URL outside official HTTPS allowlist: {u}')

if cmd in ('probe', 'probe_body'):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(sys.argv[2], timeout=3) as resp:
        if resp.status >= 400: raise SystemExit(1)
        if cmd == 'probe_body': sys.stdout.write(resp.read(65536).decode('utf8', 'replace'))
elif cmd == 'fetch':
    url, dest, limit, hosts = sys.argv[2], pathlib.Path(sys.argv[3]), int(sys.argv[4]), set(sys.argv[5].split(','))
    class OfficialRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, hdrs, newurl):
            check_url(newurl, hosts)
            return super().redirect_request(req, fp, code, msg, hdrs, newurl)
    check_url(url, hosts)
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx), OfficialRedirect())
    req = urllib.request.Request(url, headers={'User-Agent': 'rustdesk-console-installer/1'})
    with opener.open(req, timeout=60) as resp, dest.open('wb') as out:
        check_url(resp.url, hosts)
        total = 0
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk: break
            total += len(chunk)
            if total > limit: raise SystemExit('Official artifact exceeded download size limit.')
            out.write(chunk)
elif cmd == 'tag':
    tag = json.loads(pathlib.Path(sys.argv[2]).read_text(encoding='utf8')).get('tag_name', '')
    if not re.fullmatch(r'v?' + SEMVER, tag): raise SystemExit('Invalid or non-stable release tag.')
    print(tag)
elif cmd == 'verify':
    release_path, manifest_path, commit_path, repo, arch, libc = sys.argv[2:8]
    rel = json.loads(pathlib.Path(release_path).read_text(encoding='utf8'))
    tag = rel.get('tag_name', '')
    if rel.get('draft') is not False or rel.get('prerelease') is not False or not rel.get('published_at') or not re.fullmatch(r'v?' + SEMVER, tag):
        raise SystemExit('Release is not an official published stable version.')
    m_url = f'https://github.com/{repo}/releases/download/{tag}/update-manifest.json'
    assets = rel.get('assets', [])
    if not any(a.get('browser_download_url') == m_url and a.get('state') == 'uploaded' for a in assets):
        raise SystemExit('Release does not contain its finalized update-manifest.json.')
    mf = json.loads(pathlib.Path(manifest_path).read_text(encoding='utf8'))
    exp = {'schemaVersion': 1, 'repository': repo, 'component': 'backend', 'version': tag.lstrip('v'),
           'releaseId': rel['id'], 'tag': tag, 'publishedAt': rel['published_at'],
           'updaterProtocol': 1, 'maintenanceProtocol': 1, 'bundleFormat': 1}
    if any(mf.get(k) != v for k, v in exp.items()) or not re.fullmatch(r'[a-f0-9]{40}', mf.get('sourceCommit', '')):
        raise SystemExit('Release manifest identity or protocol is invalid.')
    if json.loads(pathlib.Path(commit_path).read_text(encoding='utf8')).get('sha') != mf['sourceCommit']:
        raise SystemExit('Manifest source commit differs from the official release tag.')
    target = {'os': 'linux', 'arch': arch, 'libc': libc}
    matched = [a for a in mf.get('artifacts', []) if a.get('kind') == 'archive' and a.get('platform') == target]
    if len(matched) != 1: raise SystemExit(f'Release does not provide exactly one archive for linux/{arch}/{libc}.')
    art = matched[0]; name = art.get('name', ''); size = art.get('size')
    if not re.fullmatch(r'[a-zA-Z0-9_.-]+\.tar\.gz', name): raise SystemExit('Invalid release archive name.')
    url = f'https://github.com/{repo}/releases/download/{tag}/{name}'
    asset = next((a for a in assets if a.get('name') == name), None)
    if (art.get('url') != url or not asset or asset.get('state') != 'uploaded'
            or asset.get('browser_download_url') != url or asset.get('size') != size
            or isinstance(size, bool) or not isinstance(size, int) or not 0 < size <= 512 * 1024 * 1024
            or not re.fullmatch(r'[a-f0-9]{64}', art.get('sha256', ''))):
        raise SystemExit('Manifest archive entry does not match the published release asset.')
    print(f"{tag}\t{url}\t{size}\t{art['sha256']}")
elif cmd == 'extract':
    archive, expected_size, expected_sha, dest = pathlib.Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4], pathlib.Path(sys.argv[5])
    if archive.stat().st_size != expected_size: raise SystemExit('Downloaded archive size does not match update-manifest.json.')
    digest = hashlib.sha256()
    with archive.open('rb') as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b''): digest.update(chunk)
    if digest.hexdigest() != expected_sha: raise SystemExit('Downloaded archive failed SHA-256 verification.')
    want = {'deployment/install-linux.sh', 'deployment/install_linux.py'}
    selected, seen = {}, set()
    with tarfile.open(archive, 'r:gz') as tf:
        members = tf.getmembers()
        if len(members) > 100000: raise SystemExit('Archive contains too many entries.')
        for m in members:
            rel = pathlib.PurePosixPath(m.name)
            if (rel.is_absolute() or '..' in rel.parts or '\\' in m.name
                    or not (m.isfile() or m.isdir()) or m.size < 0 or any(ord(c) < 32 for c in m.name)):
                raise SystemExit('Unsafe archive entry detected.')
            norm = str(rel)
            if norm in seen: raise SystemExit(f'Duplicate archive entry: {norm}')
            seen.add(norm)
            if norm in want:
                if not m.isfile() or m.size > 4 * 1024 * 1024: raise SystemExit(f'Invalid installer entry in archive: {norm}')
                selected[norm] = (rel, m)
        if set(selected.keys()) != want:
            raise SystemExit('Verified archive is missing deployment/install-linux.sh or deployment/install_linux.py.')
        for norm, (rel, m) in selected.items():
            out = dest.joinpath(*rel.parts); out.parent.mkdir(parents=True, exist_ok=True)
            with tf.extractfile(m) as src, out.open('xb') as dst: shutil.copyfileobj(src, dst)
            out.chmod(0o755 if norm.endswith('.sh') else 0o644)
PY
}

probe_local_http_ok() {
  if command -v curl >/dev/null 2>&1; then
    (unset HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy; curl -g --noproxy '*' -fsS --max-time 3 "$1" >/dev/null 2>&1); return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    (unset HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy; wget -q -T 3 -O /dev/null "$1" >/dev/null 2>&1); return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    run_py_helper probe "$1" >/dev/null 2>&1; return $?
  fi
  return 1
}

generate_hex_secret() {
  _ghs_val=""
  if command -v openssl >/dev/null 2>&1; then _ghs_val="$(openssl rand -hex 32 2>/dev/null | tr '[:upper:]' '[:lower:]' || true)"; fi
  if ! printf '%s\n' "$_ghs_val" | grep -Eq '^[0-9a-f]{64}$' && command -v python3 >/dev/null 2>&1; then
    _ghs_val="$(python3 -c 'import secrets; print(secrets.token_hex(32))' 2>/dev/null || true)"
  fi
  if ! printf '%s\n' "$_ghs_val" | grep -Eq '^[0-9a-f]{64}$' && [ -r /dev/urandom ] && command -v dd >/dev/null 2>&1 && command -v od >/dev/null 2>&1; then
    _ghs_val="$(dd if=/dev/urandom bs=32 count=1 2>/dev/null | od -An -tx1 2>/dev/null | tr -d ' \t\r\n' | tr '[:upper:]' '[:lower:]' || true)"
  fi
  printf '%s\n' "$_ghs_val" | grep -Eq '^[0-9a-f]{64}$' \
    || die "Failed to generate a cryptographically secure random secret (require openssl, python3, or /dev/urandom)."
  printf '%s' "$_ghs_val"
}

write_env_kv() {
  check_single_line "$2" "$3"
  if [ -z "$3" ]; then printf '%s=\n' "$2" >> "$1"
  elif printf '%s\n' "$3" | grep -Eq '^[A-Za-z0-9_./:@,+-]+$'; then printf '%s=%s\n' "$2" "$3" >> "$1"
  else
    case "$3" in
      *"'"*|*\\*)
        _wek_escaped="$(printf '%s\n' "$3" | sed 's/\\/\\\\/g; s/"/\\"/g; s/\$/$$/g')"
        printf '%s="%s"\n' "$2" "$_wek_escaped" >> "$1" ;;
      *) printf "%s='%s'\n" "$2" "$3" >> "$1" ;;
    esac
  fi
}

# --- Docker Compose & Linux systemd Execution ---

install_docker_engine() {
  [ "$OS_NAME" = "linux" ] || die "Automatic Docker installation is supported on Linux only. Install Docker Desktop first."
  [ "$(id -u)" = 0 ] || die "Installing Docker requires root privileges. Re-run with sudo."
  log_info "$(L "正在下载官方 Docker 安装脚本 (https://get.docker.com)..." "Downloading official Docker installation script (https://get.docker.com)...")"
  fetch_https "https://get.docker.com" "$TMP_DIR/get-docker.sh"
  sh "$TMP_DIR/get-docker.sh"
  if [ "$HAS_SYSTEMD" = 1 ]; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
  detect_docker_state
}

ensure_docker_ready() {
  if [ "$HAS_DOCKER" != 1 ]; then
    if [ "$INSTALL_DOCKER" = 1 ]; then install_docker_engine
    else die "Docker is not installed. Install Docker first, pass --install-docker (Linux root), or use --mode systemd."
    fi
  fi
  docker info >/dev/null 2>&1 || die "Docker daemon is not reachable. Start Docker or re-run with sudo / a user in the docker group."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 plugin ('docker compose') is required."
  DOCKER_STATE="ready"
}

compose_project_name_for_dir() {
  basename -- "$1" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g; s/^[^a-z0-9]*//'
}

check_compose_project_collision() {
  [ "$DOCKER_STATE" = "ready" ] || return 0
  _ccpc_proj="$(compose_project_name_for_dir "$INSTALL_DIR")"
  [ -n "$_ccpc_proj" ] || return 0
  _ccpc_target="$(CDPATH='' cd -- "$INSTALL_DIR" 2>/dev/null && pwd -P || printf '%s' "$INSTALL_DIR")"
  _ccpc_rows="$(docker ps -a --filter "label=com.docker.compose.project=${_ccpc_proj}" --format '{{.ID}}|{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)"
  while IFS='|' read -r _ccpc_id _ccpc_wd; do
    [ -n "$_ccpc_id" ] || continue
    _ccpc_real=""
    if [ -n "$_ccpc_wd" ]; then _ccpc_real="$(CDPATH='' cd -- "$_ccpc_wd" 2>/dev/null && pwd -P || printf '%s' "$_ccpc_wd")"; fi
    if [ -z "$_ccpc_real" ] || [ "$_ccpc_real" != "$_ccpc_target" ]; then
      die "$(L "Compose 项目名 '${_ccpc_proj}' 已被其他部署 (${_ccpc_wd:-未知目录}) 占用。请改用不同目录名（例如 ${INSTALL_DIR}-2），避免覆盖现有实例。" "Compose project '${_ccpc_proj}' is already associated with another deployment (${_ccpc_wd:-unknown directory}). Choose a directory with a distinct basename (e.g. ${INSTALL_DIR}-2) to avoid overwriting it.")"
    fi
  done <<EOF
$_ccpc_rows
EOF
}

check_fresh_docker_dir() {
  [ ! -L "$INSTALL_DIR" ] || die "Refusing symlink installation directory: $INSTALL_DIR"
  { [ ! -e "$INSTALL_DIR" ] || [ -d "$INSTALL_DIR" ]; } || die "Installation path exists and is not a directory: $INSTALL_DIR"
  if [ "$OS_NAME" = "linux" ] && [ "$INSTALL_DIR" = "$DEFAULT_LINUX_DIR" ] && [ -e /etc/rustdesk-console/installation.json ]; then
    die "An existing Linux systemd installation was detected (/etc/rustdesk-console/installation.json). Choose a different --dir or manage the systemd installation."
  fi
  for _cfd_f in .env .env.example docker-compose.yml docker-compose.yaml compose.yml compose.yaml \
    docker-compose.override.yml docker-compose.override.yaml compose.override.yml compose.override.yaml \
    current-backend current-web current-updater; do
    if [ -e "$INSTALL_DIR/$_cfd_f" ] || [ -L "$INSTALL_DIR/$_cfd_f" ]; then
      die "An installation already exists in $INSTALL_DIR (found $_cfd_f). Update with: cd '$INSTALL_DIR' && docker compose pull && docker compose up -d"
    fi
  done
  if [ -d "$INSTALL_DIR/data" ] && [ -n "$(ls -A "$INSTALL_DIR/data" 2>/dev/null || true)" ]; then
    die "Data directory $INSTALL_DIR/data is not empty. Choose a fresh --dir to avoid touching existing data."
  fi
}

warn_port_in_use() {
  if port_in_use "$1" "${2:-tcp}"; then
    log_warn "$(L "宿主机 ${2:-tcp} 端口 $1 似乎已被占用。" "${2:-tcp} port $1 appears to be in use on this host.")"
  fi
}

check_disk_space() {
  _cds_p="$(nearest_existing_dir "$1")"
  command -v df >/dev/null 2>&1 || return 0
  _cds_line="$(df -Pk "$_cds_p" 2>/dev/null | sed -n '2p' || true)"
  [ -n "$_cds_line" ] || return 0
  set -f
  # shellcheck disable=SC2086
  set -- $_cds_line
  set +f
  _cds_avail="${4:-}"
  if printf '%s\n' "$_cds_avail" | grep -Eq '^[0-9]+$' && [ "$_cds_avail" -lt 2097152 ]; then
    log_warn "$(L "磁盘 $_cds_p 剩余空间不足 2 GB（约 $((_cds_avail / 1024)) MB），拉取镜像可能失败。" "Low free disk space on $_cds_p (~$((_cds_avail / 1024)) MB < 2 GB); Docker image pulls may fail.")"
  fi
}

preflight_docker_checks() {
  ensure_docker_ready
  check_disk_space "$INSTALL_DIR"
  warn_port_in_use "$WEB_PORT" tcp
  if profiles_include "server"; then
    for _pdc_p in 21115 21116 21117 21118 21119; do warn_port_in_use "$_pdc_p" tcp; done
    warn_port_in_use 21116 udp
    if [ "${1:-fresh}" = "fresh" ]; then
      _pdc_names="$(docker ps -a --format '{{.Names}}' 2>/dev/null || true)"
      for _pdc_c in hbbs hbbr; do
        if printf '%s\n' "$_pdc_names" | grep -Fxq "$_pdc_c"; then
          die "$(L "宿主机已存在名为 '$_pdc_c' 的 Docker 容器，与内置服务端固定容器名冲突。请先移除该容器或关闭「内置服务」。" "A Docker container named '$_pdc_c' already exists and conflicts with the bundled server profile. Remove it or disable the 'server' profile.")"
        fi
      done
    fi
  fi
  if [ "$DB_TYPE" != "sqlite" ] && { [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; }; then
    log_warn "$(L "DB_HOST 为 $DB_HOST：容器内 localhost 指向容器自身，若数据库在宿主机请改用宿主机 IP。" "DB_HOST is '$DB_HOST': inside Docker containers, localhost points to the container itself, not the host DB.")"
  fi
}

write_docker_env() {
  _wde_file="$1"; _wde_jwt="$(generate_hex_secret)"; _wde_srv_token=""
  if profiles_include "server"; then _wde_srv_token="$(generate_hex_secret)"; fi
  (
    umask 077; set -C; printf '# Generated by RustDesk Console installer\n' > "$_wde_file"; set +C
    write_env_kv "$_wde_file" "JWT_SECRET" "$_wde_jwt"
    if [ -n "$PROFILES" ]; then write_env_kv "$_wde_file" "COMPOSE_PROFILES" "$PROFILES"; fi
    if profiles_include "server"; then
      write_env_kv "$_wde_file" "RUSTDESK_RELAY_ADDRESS" "$RELAY_ADDRESS"
      write_env_kv "$_wde_file" "SERVER_MANAGEMENT_TOKEN" "$_wde_srv_token"
    fi
    if [ "$REGISTRY" != "docker.io" ]; then write_env_kv "$_wde_file" "CONSOLE_IMAGE_REGISTRY" "$REGISTRY"; fi
    if [ "$DB_TYPE" != "sqlite" ]; then
      write_env_kv "$_wde_file" "DB_TYPE" "$DB_TYPE"; write_env_kv "$_wde_file" "DB_HOST" "$DB_HOST"
      write_env_kv "$_wde_file" "DB_PORT" "$DB_PORT"; write_env_kv "$_wde_file" "DB_USERNAME" "$DB_USERNAME"
      write_env_kv "$_wde_file" "DB_PASSWORD" "$DB_PASSWORD_VALUE"; write_env_kv "$_wde_file" "DB_DATABASE" "$DB_DATABASE"
      if [ "$MYSQL_EXCLUSIVE_SCHEMA" = 1 ]; then write_env_kv "$_wde_file" "SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA" "true"; fi
    fi
    if [ -n "$HTTPS_PROXY_VALUE" ]; then
      write_env_kv "$_wde_file" "HTTPS_PROXY" "$HTTPS_PROXY_VALUE"; write_env_kv "$_wde_file" "NO_PROXY" "$NO_PROXY_VALUE"
    elif [ "$NO_PROXY_SET" = 1 ]; then write_env_kv "$_wde_file" "NO_PROXY" "$NO_PROXY_VALUE"
    fi
    if [ -n "$GH_TOKEN_VALUE" ]; then write_env_kv "$_wde_file" "GITHUB_TOKEN" "$GH_TOKEN_VALUE"; fi
  )
  chmod 600 "$_wde_file"
}

apply_custom_web_port() {
  [ "$WEB_PORT_SPEC" != "21114" ] || return 0
  _acw_f="$1"
  grep -Eq "^[[:space:]]*-[[:space:]]*['\"]?21114:80['\"]?[[:space:]]*$" "$_acw_f" \
    || die "Could not locate default '21114:80' port mapping in docker-compose.yml to apply --port $WEB_PORT_SPEC."
  sed "s/^\([[:space:]]*-[[:space:]]*\)['\"]*21114:80['\"]*[[:space:]]*$/\1'${WEB_PORT_SPEC}:80'/" "$_acw_f" > "${_acw_f}.tmp"
  mv "${_acw_f}.tmp" "$_acw_f"
}

wait_for_docker_health() {
  _wfdh_port="${1:-21114}"; _wfdh_host="${2:-127.0.0.1}"
  _wfdh_url="http://${_wfdh_host}:${_wfdh_port}/api/system-update/health"
  log_info "$(L "正在等待 RustDesk Console 健康检查就绪 (${_wfdh_url})..." "Waiting for RustDesk Console health endpoint (${_wfdh_url})...")"
  _wfdh_i=0
  while [ "$_wfdh_i" -lt 45 ]; do
    if probe_local_http_ok "$_wfdh_url"; then
      if [ "$USE_COLOR" = 1 ]; then printf '\r\033[K'; fi
      log_ok "$(L "服务健康检查已就绪！" "Health endpoint is ready!")"; return 0
    fi
    _wfdh_i=$((_wfdh_i + 1))
    if [ "$USE_COLOR" = 1 ]; then
      _wfdh_fill=$((_wfdh_i * 20 / 45))
      printf '\r  %s[%s%s]%s %s (%ds / 90s)' "$C_CYAN" "$(repeat_glyph "$G_BAR_F" "$_wfdh_fill")" \
        "$(repeat_glyph "$G_BAR_E" $((20 - _wfdh_fill)))" "$C_RST" "$(L "等待服务启动..." "Waiting for startup...")" "$((_wfdh_i * 2))"
    fi
    sleep 2
  done
  if [ "$USE_COLOR" = 1 ]; then printf '\r\033[K'; fi
  return 1
}

print_docker_success_card() {
  _pds_host="${HOST_IP:-<host>}"; _pds_local=0; _pds_ip_note=""
  if [ "$WEB_BIND" = "127.0.0.1" ] || [ "$WEB_BIND" = "[::1]" ]; then _pds_local=1; _pds_host="$WEB_BIND"
  elif [ -n "$WEB_BIND" ] && [ "$WEB_BIND" != "0.0.0.0" ] && [ "$WEB_BIND" != "[::]" ]; then _pds_host="$WEB_BIND"
  fi
  if [ "$_pds_local" = 1 ]; then
    _pds_ports="$(L "仅本机反代 (${WEB_PORT} 无需对外放行)" "localhost-only (do not expose ${WEB_PORT})")"
    if profiles_include "server"; then _pds_ports="${_pds_ports}; 21115-21119/tcp, 21116/udp"; fi
  else
    _pds_ports="${WEB_PORT}/tcp"
    if profiles_include "server"; then _pds_ports="${WEB_PORT}/tcp, 21115-21119/tcp, 21116/udp"; fi
    if [ "$_pds_host" = "$HOST_IP" ] && [ -n "$HOST_IP" ] && [ "$HOST_IP_PRIVATE" = 1 ]; then
      _pds_ip_note=" $(L "（内网IP，云服务器请换公网IP/域名）" "(LAN IP; use public IP/domain on VPS)")"
    fi
  fi
  _pds_fw_note="$_pds_ports"
  if [ -n "$FW_NAME" ]; then _pds_fw_note="$_pds_ports $(L "（检测到本机 $FW_NAME，别忘放行安全组）" "($FW_NAME active; also check cloud firewall)")"; fi
  printf '\n  %s%s%s%s\n  %s%s%s  %s%s %s%s\n  %s%s%s%s\n' \
    "$C_OK" "$G_TL" "$UI_RULE" "$C_RST" "$C_OK" "$G_VL" "$C_RST" "$C_OK" "$G_OK" \
    "$(L "RustDesk Console 安装完成 (Docker Compose)" "RustDesk Console Installed (Docker Compose)")" "$C_RST" "$C_OK" "$G_ML" "$UI_RULE" "$C_RST"
  tui_kv_line "$C_OK" "安装目录" "Install dir" "$C_SOFT" "$INSTALL_DIR"
  tui_kv_line "$C_OK" "配置文件" "Config file" "$C_WHITE" "$INSTALL_DIR/.env (mode 600)"
  tui_kv_line "$C_OK" "监听端口" "Web port" "$C_CYAN" "${WEB_PORT_SPEC}"
  tui_kv_line "$C_OK" "初始地址" "Setup URL" "$C_CYAN" "http://$_pds_host:${WEB_PORT}/setup$_pds_ip_note"
  tui_kv_line "$C_OK" "放行端口" "Firewall" "$C_WARN" "$_pds_fw_note"
  printf '  %s%s%s%s\n' "$C_OK" "$G_ML" "$UI_RULE" "$C_RST"
  printf '  %s%s%s  %s1.%s %s\n' "$C_OK" "$G_VL" "$C_RST" "$C_WHITE" "$C_RST" "$(L "完成 /setup 初始化前，请限制 ${WEB_PORT} 端口仅允许本机或可信内网访问。" "Restrict port ${WEB_PORT} to localhost or trusted LAN until /setup is completed.")"
  printf '  %s%s%s  %s2.%s %s http://%s:%s/setup %s\n' "$C_OK" "$G_VL" "$C_RST" "$C_WHITE" "$C_RST" "$(L "在浏览器打开" "Open")" "$_pds_host" "$WEB_PORT" "$(L "创建首个管理员账号。" "to create the first administrator account.")"
  if profiles_include "server"; then
    printf '  %s%s%s  %s3.%s %s\n' "$C_OK" "$G_VL" "$C_RST" "$C_WHITE" "$C_RST" "$(L "在「设置 -> 服务端管理」填写 http://hbbs:21120 与 .env 中的 SERVER_MANAGEMENT_TOKEN（放行 21115-21119，21116 TCP/UDP）。" "In Settings -> Server Management, set http://hbbs:21120 + SERVER_MANAGEMENT_TOKEN from .env (ports 21115-21119; 21116 TCP/UDP).")"
  fi
  if profiles_include "updater"; then
    printf '  %s%s%s  %s*%s  %s\n' "$C_OK" "$G_VL" "$C_RST" "$C_OK" "$C_RST" "$(L "已启用 WebUI 一键更新（设置 -> 系统更新）。" "WebUI one-click updates enabled (Settings -> System Update).")"
  else
    printf "  %s%s%s  %s*%s  %s cd '%s' && docker compose pull && docker compose up -d\n" "$C_OK" "$G_VL" "$C_RST" "$C_SOFT" "$C_RST" "$(L "后续手动更新：" "Manual updates:")" "$INSTALL_DIR"
  fi
  printf '  %s%s%s%s\n\n' "$C_OK" "$G_BL" "$UI_RULE" "$C_RST"
}

run_docker_install() {
  if profiles_include "server"; then validate_relay_address "$RELAY_ADDRESS"; fi
  if [ "$DB_TYPE" != "sqlite" ] && profiles_include "updater" && [ "$MYSQL_EXCLUSIVE_SCHEMA" != 1 ]; then
    die "WebUI updates with MySQL/MariaDB require --mysql-exclusive-schema to confirm a dedicated database schema."
  fi
  _rdi_raw_base="https://raw.githubusercontent.com/$REPO/$GIT_REF"
  if [ "$DRY_RUN" = 1 ]; then
    printf '\n=== Dry-Run Plan (Docker Compose) ===\nPlatform:         %s / %s (linux/%s images)\nInstall dir:      %s\nWeb port:         %s\nSource ref:       %s\nImage registry:   %s\nCompose profiles: %s\n' \
      "$OS_NAME" "$HOST_ARCH" "$DOCKER_ARCH" "$INSTALL_DIR" "$WEB_PORT_SPEC" "$GIT_REF" "$REGISTRY" "${PROFILES:-none (backend + web only)}"
    if profiles_include "server"; then printf 'Relay address:    %s\n' "$RELAY_ADDRESS"; fi
    printf 'Database engine:  %s\n' "$DB_TYPE"
    if [ -n "$HTTPS_PROXY_VALUE" ]; then printf 'Updater proxy:    %s (NO_PROXY=%s)\n' "$(redact_url_userinfo "$HTTPS_PROXY_VALUE")" "$NO_PROXY_VALUE"; fi
    if [ -n "$GH_TOKEN_VALUE" ]; then printf 'GitHub token:     (configured)\n'; fi
    printf 'Start containers: %s\nFiles to fetch:\n  - %s/docker-compose.yml\n  - %s/.env.example\n' "$([ "$NO_START" = 1 ] && printf 'no' || printf 'yes')" "$_rdi_raw_base" "$_rdi_raw_base"
    return 0
  fi

  check_fresh_docker_dir
  dir_writable "$INSTALL_DIR" || die "Cannot write to $INSTALL_DIR. Re-run with sudo or pick a writable --dir (e.g. \$HOME/rustdesk-console)."
  if [ "$NO_START" != 1 ]; then preflight_docker_checks fresh; fi
  check_compose_project_collision
  _rdi_stage="$TMP_DIR/compose-files"; mkdir -p "$_rdi_stage"
  log_info "$(L "正在下载官方 docker-compose.yml 与 .env.example (ref: $GIT_REF)..." "Downloading official docker-compose.yml and .env.example (ref: $GIT_REF)...")"
  fetch_https "$_rdi_raw_base/docker-compose.yml" "$_rdi_stage/docker-compose.yml"
  fetch_https "$_rdi_raw_base/.env.example" "$_rdi_stage/.env.example"
  apply_custom_web_port "$_rdi_stage/docker-compose.yml"
  check_fresh_docker_dir
  mkdir -p "$INSTALL_DIR" || die "Cannot create directory $INSTALL_DIR. Re-run with sudo or pick a writable --dir."
  (set -C; cat "$_rdi_stage/docker-compose.yml" > "$INSTALL_DIR/docker-compose.yml")
  (set -C; cat "$_rdi_stage/.env.example" > "$INSTALL_DIR/.env.example")
  chmod 644 "$INSTALL_DIR/docker-compose.yml" "$INSTALL_DIR/.env.example"
  write_docker_env "$INSTALL_DIR/.env"
  log_ok "$(L "已安全写入配置文件 $INSTALL_DIR/.env (权限 0600)。" "Wrote protected configuration to $INSTALL_DIR/.env (mode 600).")"
  if [ "$NO_START" = 1 ]; then
    if [ "$USE_COLOR" = 1 ]; then
      printf '\n  %s%s%s%s\n  %s%s%s  %s%s %s%s\n  %s%s%s%s\n' \
        "$C_OK" "$G_TL" "$UI_RULE" "$C_RST" "$C_OK" "$G_VL" "$C_RST" "$C_OK" "$G_OK" \
        "$(L "配置文件已生成（--no-start 模式）" "Configuration Files Ready (--no-start)")" "$C_RST" "$C_OK" "$G_ML" "$UI_RULE" "$C_RST"
      tui_kv_line "$C_OK" "配置文件" "Config file" "$C_WHITE" "$INSTALL_DIR/.env (0600)"
      tui_kv_line "$C_OK" "监听端口" "Web port" "$C_CYAN" "${WEB_PORT_SPEC}"
      tui_kv_line "$C_OK" "启动命令" "Start cmd" "$C_CYAN" "cd '$INSTALL_DIR' && docker compose up -d"
      printf '  %s%s%s%s\n\n' "$C_OK" "$G_BL" "$UI_RULE" "$C_RST"
    else
      printf "\nConfiguration written to %s (web port: %s).\nReview %s/.env, then run:\n  cd '%s' && docker compose up -d\n" "$INSTALL_DIR" "$WEB_PORT_SPEC" "$INSTALL_DIR" "$INSTALL_DIR"
    fi
    return 0
  fi
  if [ "$WEB_BIND" != "127.0.0.1" ] && [ "$WEB_BIND" != "[::1]" ]; then
    log_warn "$(L "端口 ${WEB_PORT} 将对外监听；完成 /setup 初始化前请限制访问（仅本机监听请使用 --port 127.0.0.1:${WEB_PORT}）。" "Port ${WEB_PORT} will be published on all interfaces; restrict access until /setup completes (or pass --port 127.0.0.1:${WEB_PORT} for localhost-only binding).")"
  fi
  log_info "$(L "正在拉取镜像并启动容器 ($INSTALL_DIR)..." "Pulling images and starting containers in $INSTALL_DIR...")"
  (cd "$INSTALL_DIR" && unset_compose_env && docker compose pull && docker compose up -d)
  _rdi_phost="$(probe_host_for_bind "$WEB_BIND")"
  if ! wait_for_docker_health "$WEB_PORT" "$_rdi_phost"; then
    log_err "$(L "容器已启动，但 http://${_rdi_phost}:${WEB_PORT}/api/system-update/health 未在超时内就绪。" "Containers started, but http://${_rdi_phost}:${WEB_PORT}/api/system-update/health did not become ready in time.")"
    (cd "$INSTALL_DIR" && docker compose ps && docker compose logs --tail=30) >&2 || true; exit 1
  fi
  print_docker_success_card
}

ensure_bootstrap_python() {
  if command -v python3 >/dev/null 2>&1; then return 0; fi
  log_info "$(L "正在安装 python3 以校验官方发布清单与 SHA-256..." "Installing python3 for official release manifest and SHA-256 verification...")"
  case "$PKG_MANAGER" in
    apt-get) apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3 ca-certificates ;;
    dnf) dnf install -y python3 ca-certificates ;;
    apk) apk add --no-cache python3 ca-certificates ;;
    *) die "Supported package managers for systemd mode: apt-get, dnf, apk." ;;
  esac
}

check_fresh_systemd_host() {
  if _cfs_p="$(systemd_existing_path)"; then
    die "An existing standard Linux installation path was detected ($_cfs_p). Use WebUI System Update or rustdesk-console-recover instead."
  fi
  if [ -d /var/lib/rustdesk-console ] && [ -n "$(ls -A /var/lib/rustdesk-console 2>/dev/null || true)" ]; then
    die "Data directory /var/lib/rustdesk-console is not empty. Standard Linux installation requires a fresh host."
  fi
}

run_systemd_install() {
  [ "$OS_NAME" = "linux" ] || die "Standard Linux systemd installation is only supported on Linux hosts."
  if [ "$DRY_RUN" != 1 ]; then
    [ "$(id -u)" = 0 ] || die "Standard Linux systemd installation requires root privileges. Re-run with sudo."
    [ "$HAS_SYSTEMD" = 1 ] || die "Standard Linux installation requires a host booted with systemd (/run/systemd/system)."
    [ -n "$PKG_MANAGER" ] || die "Supported package managers for systemd installation: apt-get, dnf, apk."
    check_fresh_systemd_host
  fi
  [ -z "$CONFIG_FILE" ] || [ -f "$CONFIG_FILE" ] || die "Specified --config file does not exist: $CONFIG_FILE"
  if [ "$DRY_RUN" = 1 ]; then
    printf '\n=== Dry-Run Plan (Linux systemd) ===\nPlatform:    linux / %s (%s)\nBackend tag: %s\nWeb tag:     %s\n' "$HOST_ARCH" "$HOST_LIBC" "$BACKEND_TAG" "$WEB_TAG"
    if [ -n "$CONFIG_FILE" ]; then printf 'Config file: %s\n' "$CONFIG_FILE"; fi
    printf 'Action:      Verify official update-manifest.json + archive SHA-256, then run deployment/install-linux.sh\n'; return 0
  fi
  ensure_bootstrap_python
  _rsi_hosts="api.github.com,github.com,release-assets.githubusercontent.com,objects.githubusercontent.com"
  _rsi_api_base="https://api.github.com/repos/$REPO"
  if [ "$BACKEND_TAG" = "latest" ]; then _rsi_rel_url="$_rsi_api_base/releases/latest"; else _rsi_rel_url="$_rsi_api_base/releases/tags/$BACKEND_TAG"; fi
  log_info "$(L "正在获取官方稳定版发布元数据 ($BACKEND_TAG)..." "Resolving official stable release metadata ($BACKEND_TAG)...")"
  fetch_python_https "$_rsi_rel_url" "$TMP_DIR/release.json" 4194304 "$_rsi_hosts" || fetch_fail_hint "Failed to fetch release metadata"
  _rsi_tag="$(run_py_helper tag "$TMP_DIR/release.json")" || die "Failed to resolve an official stable release tag."
  fetch_python_https "https://github.com/$REPO/releases/download/$_rsi_tag/update-manifest.json" "$TMP_DIR/manifest.json" 4194304 "$_rsi_hosts" || fetch_fail_hint "Failed to fetch update-manifest.json"
  fetch_python_https "$_rsi_api_base/commits/$_rsi_tag" "$TMP_DIR/commit.json" 4194304 "$_rsi_hosts" || fetch_fail_hint "Failed to fetch release commit metadata"
  _rsi_meta="$(verify_systemd_manifest "$TMP_DIR/release.json" "$TMP_DIR/manifest.json" "$TMP_DIR/commit.json" "$REPO" "$HOST_ARCH" "$HOST_LIBC")" \
    || die "Official release manifest verification failed."
  _rsi_tab="$(printf '\t')"
  IFS="$_rsi_tab" read -r _rsi_verified_tag _rsi_archive_url _rsi_archive_size _rsi_archive_sha <<EOF
$_rsi_meta
EOF
  log_info "$(L "正在下载并校验官方后端发布包 ($_rsi_verified_tag, linux-$HOST_ARCH, $HOST_LIBC)..." "Downloading and verifying official backend archive ($_rsi_verified_tag, linux-$HOST_ARCH, $HOST_LIBC)...")"
  fetch_python_https "$_rsi_archive_url" "$TMP_DIR/backend.tar.gz" "$_rsi_archive_size" "$_rsi_hosts" || die "Failed to download official backend archive."
  mkdir -p "$TMP_DIR/bundle"
  extract_verified_installer "$TMP_DIR/backend.tar.gz" "$_rsi_archive_size" "$_rsi_archive_sha" "$TMP_DIR/bundle" || die "Archive integrity or safety verification failed."
  rm -f "$TMP_DIR/backend.tar.gz"
  log_info "$(L "校验通过，移交至官方安装器 (deployment/install-linux.sh)..." "Handing off to verified official installer (deployment/install-linux.sh)...")"
  if [ -n "$CONFIG_FILE" ]; then
    sh "$TMP_DIR/bundle/deployment/install-linux.sh" --backend-tag "$_rsi_verified_tag" --web-tag "$WEB_TAG" --config "$(CDPATH='' cd -- "$(dirname -- "$CONFIG_FILE")" && pwd)/$(basename -- "$CONFIG_FILE")"
  else sh "$TMP_DIR/bundle/deployment/install-linux.sh" --backend-tag "$_rsi_verified_tag" --web-tag "$WEB_TAG"
  fi
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help=*|--yes=*|--non-interactive=*|--dry-run=*|--mysql-exclusive-schema=*|--install-docker=*|--no-start=*)
        die "Option ${1%%=*} does not take a value." ;;
      --*=*) _pa_opt="${1%%=*}"; _pa_val="${1#*=}"; shift; set -- "$_pa_opt" "$_pa_val" "$@" ;;
    esac
    case "$1" in
      -h|--help) usage; exit 0 ;;
      --lang) require_value "$@"; normalize_lang "$2"; LANG_SET=1; shift 2 ;;
      --mode) require_value "$@"; MODE="$2"; shift 2 ;;
      -y|--yes|--non-interactive) ASSUME_YES=1; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      --ref) require_value "$@"; GIT_REF="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --dir) require_value "$@"; INSTALL_DIR="$2"; DIR_SET=1; DOCKER_FLAGS_USED=1; shift 2 ;;
      --port) require_value "$@"; WEB_PORT_SPEC="$2"; WEB_PORT_SET=1; DOCKER_FLAGS_USED=1; shift 2 ;;
      --profiles) require_value "$@"; PROFILES="$2"; PROFILES_SET=1; DOCKER_FLAGS_USED=1; shift 2 ;;
      --registry) require_value "$@"; REGISTRY="$2"; REGISTRY_SET=1; DOCKER_FLAGS_USED=1; shift 2 ;;
      --relay-address) require_value "$@"; RELAY_ADDRESS="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --db-type) require_value "$@"; DB_TYPE="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --db-host) require_value "$@"; DB_HOST="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --db-port) require_value "$@"; DB_PORT="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --db-user) require_value "$@"; DB_USERNAME="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --db-name) require_value "$@"; DB_DATABASE="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --mysql-exclusive-schema) MYSQL_EXCLUSIVE_SCHEMA=1; DOCKER_FLAGS_USED=1; shift ;;
      --https-proxy) require_value "$@"; HTTPS_PROXY_VALUE="$2"; DOCKER_FLAGS_USED=1; shift 2 ;;
      --no-proxy) require_value "$@"; NO_PROXY_VALUE="$2"; NO_PROXY_SET=1; DOCKER_FLAGS_USED=1; shift 2 ;;
      --install-docker) INSTALL_DOCKER=1; DOCKER_FLAGS_USED=1; shift ;;
      --no-start) NO_START=1; DOCKER_FLAGS_USED=1; shift ;;
      --backend-tag) require_value "$@"; BACKEND_TAG="$2"; SYSTEMD_FLAGS_USED=1; shift 2 ;;
      --web-tag) require_value "$@"; WEB_TAG="$2"; SYSTEMD_FLAGS_USED=1; shift 2 ;;
      --config) require_value "$@"; CONFIG_FILE="$2"; SYSTEMD_FLAGS_USED=1; shift 2 ;;
      *) die "Unknown option: $1 (run with --help for usage)." ;;
    esac
  done

  case "$MODE" in auto|docker|systemd) ;; *) die "Invalid --mode '$MODE'. Allowed values: auto, docker, systemd." ;; esac
  if [ -n "${DB_PASSWORD:-}" ]; then check_single_line "DB_PASSWORD" "$DB_PASSWORD"; DB_PASSWORD_VALUE="$DB_PASSWORD"; DOCKER_FLAGS_USED=1; fi
  if [ -n "${CONSOLE_GITHUB_TOKEN:-}" ]; then check_single_line "CONSOLE_GITHUB_TOKEN" "$CONSOLE_GITHUB_TOKEN"; GH_TOKEN_VALUE="$CONSOLE_GITHUB_TOKEN"; DOCKER_FLAGS_USED=1; fi
  if [ "$DOCKER_FLAGS_USED" = 1 ] && [ "$SYSTEMD_FLAGS_USED" = 1 ]; then die "Cannot combine Docker Compose options with Linux systemd options (--backend-tag/--web-tag/--config)."; fi
  if [ "$MODE" = "auto" ] && [ "$SYSTEMD_FLAGS_USED" = 1 ]; then MODE="systemd"; fi
  if [ "$MODE" = "docker" ] && [ "$SYSTEMD_FLAGS_USED" = 1 ]; then die "Linux systemd options (--backend-tag/--web-tag/--config) cannot be used with --mode docker."; fi
  if [ "$MODE" = "systemd" ] && [ "$DOCKER_FLAGS_USED" = 1 ]; then die "Docker Compose options (and DB_PASSWORD / CONSOLE_GITHUB_TOKEN) cannot be used with --mode systemd; pass a --config file instead."; fi
  validate_ref "$GIT_REF"
  if [ "$DIR_SET" = 1 ]; then validate_install_dir "$INSTALL_DIR"; fi
  if [ "$WEB_PORT_SET" = 1 ]; then validate_web_port "$WEB_PORT_SPEC"; fi
  if [ "$PROFILES_SET" = 1 ]; then normalize_profiles "$PROFILES"; fi
  if [ "$REGISTRY_SET" = 1 ]; then normalize_registry "$REGISTRY"; fi
  DB_TYPE="$(printf '%s' "$DB_TYPE" | tr '[:upper:]' '[:lower:]')"
  case "$DB_TYPE" in sqlite|mysql|mariadb) ;; *) die "Invalid --db-type '$DB_TYPE'. Allowed values: sqlite, mysql, mariadb." ;; esac
  if [ -n "$RELAY_ADDRESS" ]; then validate_relay_address "$RELAY_ADDRESS"; fi
  check_single_line "--db-host" "$DB_HOST"; validate_port "--db-port" "$DB_PORT"
  check_single_line "--db-user" "$DB_USERNAME"; check_single_line "--db-name" "$DB_DATABASE"
  validate_proxy_url "$HTTPS_PROXY_VALUE"; check_single_line "--no-proxy" "$NO_PROXY_VALUE"
  validate_tag "--backend-tag" "$BACKEND_TAG"; validate_tag "--web-tag" "$WEB_TAG"
}

main() {
  trap cleanup EXIT; trap on_sigint INT; trap on_sigterm TERM
  parse_args "$@"; detect_platform
  if [ "$ASSUME_YES" != 1 ] && [ "$DRY_RUN" != 1 ] && [ "${CI:-}" != "true" ] && has_tty; then INTERACTIVE=1; fi
  init_ui
  if [ "$DRY_RUN" != 1 ]; then
    _m_tmpbase="${TMPDIR:-/tmp}"
    if [ "$OS_NAME" = "linux" ] && [ -z "${TMPDIR:-}" ] && [ -d /var/tmp ] && [ -w /var/tmp ]; then _m_tmpbase="/var/tmp"; fi
    TMP_DIR="$(mktemp -d "${_m_tmpbase}/rustdesk-console-install.XXXXXX")"; chmod 700 "$TMP_DIR"
  fi
  if [ "$INTERACTIVE" = 1 ]; then run_interactive_wizard
  elif [ "$MODE" = "auto" ]; then MODE="docker"
  fi
  case "$MODE" in docker) run_docker_install ;; systemd) run_systemd_install ;; esac
}

main "$@"
