#!/bin/sh
set -eu

case " $* " in
  *" compose-bootstrap.mjs "*|*"/compose-bootstrap.mjs"*)
    umask 077
    exec "$@"
    ;;
esac

case " $* " in
  *" --system-update-mode=updater "*|*" --system-update-mode=docker-daemon "*|*" --system-update-mode=worker "*|*" --system-update-mode=recover "*)
    case "${1:-}" in
      --*) set -- node /app/dist/main.js "$@" ;;
    esac
    umask 077
    unset HTTP_PROXY http_proxy ALL_PROXY all_proxy
    if [ -n "${HTTPS_PROXY:-}${https_proxy:-}" ]; then
      export NODE_USE_ENV_PROXY=1
    fi
    exec "$@"
    ;;
esac

if [ "$(id -u)" = 0 ]; then
  data_dir="${DATA_DIR:-/data}"
  while [ "$data_dir" != "/" ] && [ "${data_dir%/}" != "$data_dir" ]; do
    data_dir="${data_dir%/}"
  done
  is_root_data_dir=0
  if [ "$data_dir" = "/" ]; then
    is_root_data_dir=1
  elif [ -d "$data_dir" ] && [ "$(cd "$data_dir" 2>/dev/null && pwd -P)" = "/" ]; then
    is_root_data_dir=1
  fi
  if [ "$is_root_data_dir" != 1 ]; then
    mkdir -p "$data_dir"
    chown -h 1000:1000 "$data_dir"
    escaped_data_dir=$(printf '%s' "$data_dir" | sed 's/[][\\*?]/\\&/g')
    find "$data_dir" -xdev \
      \( -path "$escaped_data_dir/server" -o -path "$escaped_data_dir/server-relay" -o -path "$escaped_data_dir/management" -o -path "$escaped_data_dir/.system-update" \) -prune -o \
      \( \! -user 1000 -o \! -group 1000 \) -exec chown -h 1000:1000 {} +
  fi
  # Always drop API privileges to 1000:1000 with supplementary groups cleared.
  # The API container never accesses /var/run/docker.sock or updater state.
  unset GITHUB_TOKEN
  exec su-exec "1000:1000" "$@"
fi
exec "$@"
