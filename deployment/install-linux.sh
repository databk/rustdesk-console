#!/bin/sh
set -eu
umask 077
if [ "$(id -u)" != 0 ]; then
  echo 'Run the standard installer as root.' >&2
  exit 1
fi
if [ "$(uname -s)" != Linux ] || ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; then
  echo 'Standard installation requires a Linux host booted with systemd.' >&2
  exit 1
fi

need_mysql=0
config_file=""
set_args_check() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --config=*)
        config_file="${1#--config=}"
        ;;
      --config)
        if [ $# -ge 2 ]; then
          config_file="$2"
          shift
        fi
        ;;
    esac
    shift
  done
}
set_args_check "$@"
if [ -n "$config_file" ] && [ -f "$config_file" ]; then
  if tr -d '\r' < "$config_file" | grep -Eiq '^[[:space:]]*DB_TYPE[[:space:]]*=[[:space:]]*["'\'']?[[:space:]]*(mysql|mariadb)[[:space:]]*["'\'']?[[:space:]]*$'; then
    need_mysql=1
  fi
fi

if command -v apt-get >/dev/null 2>&1; then
  apt-get update
  pkgs="python3 ca-certificates libstdc++6 libatomic1 util-linux sqlite3"
  if [ "$need_mysql" = 1 ]; then pkgs="$pkgs default-mysql-client"; fi
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $pkgs
elif command -v dnf >/dev/null 2>&1; then
  pkgs="python3 ca-certificates libstdc++ libatomic util-linux sqlite"
  if [ "$need_mysql" = 1 ]; then pkgs="$pkgs mariadb"; fi
  dnf install -y $pkgs
elif command -v apk >/dev/null 2>&1; then
  pkgs="python3 ca-certificates libstdc++ libatomic util-linux sqlite"
  if [ "$need_mysql" = 1 ]; then pkgs="$pkgs mariadb-client mariadb-connector-c"; fi
  apk add --no-cache $pkgs
else
  echo 'Supported package managers: apt-get, dnf, apk. No services were changed.' >&2
  exit 1
fi
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec python3 "$script_dir/install_linux.py" "$@"
