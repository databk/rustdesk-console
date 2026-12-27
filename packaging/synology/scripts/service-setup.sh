# Shared configuration and service helpers for the Synology package.
# This file is sourced by the package lifecycle scripts.

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
umask 077

PACKAGE_NAME="rustdesk-console"
NODE_BIN="/var/packages/Node.js_v26/target/usr/local/bin/node"
RUNTIME_DIR="${SYNOPKG_PKGDEST:-}/share/rustdesk-console"
PUBLIC_DIR="${RUNTIME_DIR}/public"
VAR_DIR="${SYNOPKG_PKGVAR:-}"
ENV_FILE="${VAR_DIR}/backend.env"
DEFAULT_ENV_FILE="${RUNTIME_DIR}/backend.env"
PID_FILE="${VAR_DIR}/rustdesk-console.pid"
LOG_FILE="${VAR_DIR}/rustdesk-console.log"

require_package_env() {
  if [ -z "${SYNOPKG_PKGNAME:-}" ] || [ -z "${SYNOPKG_PKGDEST:-}" ] || [ -z "${SYNOPKG_PKGVAR:-}" ]; then
    echo "Error: Synology package environment variables are not set." >&2
    echo "Run this script through synopkg or Package Center." >&2
    return 1
  fi
  return 0
}

log_msg() {
  if [ -n "${LOG_FILE:-}" ]; then
    printf '%s - %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date)" "$*" >> "$LOG_FILE" 2>/dev/null || true
  fi
}

user_message() {
  if [ -n "${SYNOPKG_TEMP_LOGFILE:-}" ]; then
    printf '%s\n' "$*" >> "$SYNOPKG_TEMP_LOGFILE" 2>/dev/null || true
  fi
  printf '%s\n' "$*" >&2
}

fail_message() {
  user_message "$*"
  log_msg "$*"
}

ensure_dirs() {
  [ -n "${VAR_DIR:-}" ] || return 1
  mkdir -p "$VAR_DIR" || return 1
  chmod 0750 "$VAR_DIR" 2>/dev/null || true
  return 0
}

has_effective_jwt_secret() {
  jwt_line="$(grep '^JWT_SECRET=' "$ENV_FILE" 2>/dev/null | tail -n 1 || true)"
  [ -n "$jwt_line" ] || return 1
  jwt_value="${jwt_line#JWT_SECRET=}"
  jwt_value="$(printf '%s' "$jwt_value" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  case "$jwt_value" in
    \"*\")
      jwt_value=${jwt_value#\"}
      jwt_value=${jwt_value%\"}
      ;;
    \'*\')
      jwt_value=${jwt_value#\'}
      jwt_value=${jwt_value%\'}
      ;;
  esac
  jwt_value="$(printf '%s' "$jwt_value" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  [ -n "$jwt_value" ]
}

generate_jwt_secret() {
  secret="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" || return 1
  case "$secret" in
    *[!a-f0-9]*|'') return 1 ;;
  esac
  [ "${#secret}" -eq 64 ] || return 1
  printf '%s\n' "$secret"
}

ensure_env_key() {
  key="$1"
  value="$2"
  if grep -Eq "^${key}=[^[:space:]]" "$ENV_FILE" 2>/dev/null; then
    return 0
  fi
  tmp="${ENV_FILE}.tmp.$$"
  {
    grep -Ev "^${key}=" "$ENV_FILE" 2>/dev/null || true
    printf '%s=%s\n' "$key" "$value"
  } > "$tmp" || {
    rm -f "$tmp" 2>/dev/null || true
    return 1
  }
  chmod 0600 "$tmp" 2>/dev/null || {
    rm -f "$tmp" 2>/dev/null || true
    return 1
  }
  mv -f "$tmp" "$ENV_FILE" || {
    rm -f "$tmp" 2>/dev/null || true
    return 1
  }
  return 0
}

ensure_env() {
  ensure_dirs || return 1

  if [ ! -f "$ENV_FILE" ]; then
    if [ -f "$DEFAULT_ENV_FILE" ]; then
      cp "$DEFAULT_ENV_FILE" "$ENV_FILE" || return 1
    else
      {
        printf '%s\n' '# RustDesk Console backend configuration.'
        printf '%s\n' 'DB_TYPE=sqlite'
        printf '%s\n' 'LOG_LEVEL=log'
        printf '%s\n' 'JWT_SECRET='
      } > "$ENV_FILE" || return 1
    fi
    chmod 0600 "$ENV_FILE" 2>/dev/null || return 1
  fi

  ensure_env_key DB_TYPE sqlite || return 1
  ensure_env_key PUBLIC_DIR "$PUBLIC_DIR" || return 1
  ensure_env_key DATA_DIR "$VAR_DIR" || return 1
  ensure_env_key PORT "${SYNOPKG_PKGPORT:-21114}" || return 1
  ensure_env_key HOST 0.0.0.0 || return 1

  if ! has_effective_jwt_secret; then
    secret="$(generate_jwt_secret)" || return 1
    tmp="${ENV_FILE}.tmp.$$"
    {
      grep -Ev '^JWT_SECRET=' "$ENV_FILE" 2>/dev/null || true
      printf 'JWT_SECRET=%s\n' "$secret"
    } > "$tmp" || {
      rm -f "$tmp" 2>/dev/null || true
      return 1
    }
    chmod 0600 "$tmp" 2>/dev/null || {
      rm -f "$tmp" 2>/dev/null || true
      return 1
    }
    mv -f "$tmp" "$ENV_FILE" || {
      rm -f "$tmp" 2>/dev/null || true
      return 1
    }
  fi

  chmod 0600 "$ENV_FILE" 2>/dev/null || return 1
  return 0
}

load_env() {
  [ -f "$ENV_FILE" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|'#'*) continue ;;
      *=*) key=${line%%=*}; value=${line#*=} ;;
      *) continue ;;
    esac
    case "$key" in
      ''|[!A-Za-z_]*|*[!A-Za-z0-9_]*) continue ;;
    esac
    case "$value" in
      \'*\'|\"*\") value=${value#?}; value=${value%?} ;;
    esac
    export "$key=$value"
  done < "$ENV_FILE"
}

read_pid() {
  [ -r "$PID_FILE" ] || return 1
  pid="$(head -n 1 "$PID_FILE" 2>/dev/null | tr -d '[:space:]')"
  case "$pid" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$pid"
}

pid_alive() {
  pid="$(read_pid)" || return 1
  kill -0 "$pid" 2>/dev/null
}

check_runtime() {
  [ -x "$NODE_BIN" ] || return 1
  [ -f "$RUNTIME_DIR/dist/main.js" ] || return 1
  [ -f "$RUNTIME_DIR/package.json" ] || return 1
  [ -f "$RUNTIME_DIR/release-metadata.json" ] || return 1
  [ -f "$RUNTIME_DIR/network/tcp-observation.js" ] || return 1
  [ -d "$RUNTIME_DIR/node_modules" ] || return 1
  [ -f "$PUBLIC_DIR/index.html" ] || return 1
  [ -f "$PUBLIC_DIR/system-update-health.json" ] || return 1
  return 0
}

prestart_service() {
  if ! check_runtime; then
    fail_message "RustDesk Console runtime or Node.js_v26 is missing. Reinstall the package and its dependencies."
    return 150
  fi
  return 0
}

start_service() {
  if pid_alive; then
    log_msg "RustDesk Console is already running (PID $(read_pid))."
    return 0
  fi
  rm -f "$PID_FILE" 2>/dev/null || true

  if ! check_runtime; then
    fail_message "RustDesk Console runtime or Node.js_v26 is missing. Reinstall the package and its dependencies."
    return 150
  fi

  if ! ensure_env; then
    fail_message "Failed to prepare RustDesk Console configuration in $VAR_DIR."
    return 1
  fi
  load_env

  export NODE_ENV=production
  export PUBLIC_DIR="${PUBLIC_DIR:-${RUNTIME_DIR}/public}"
  export DATA_DIR="${DATA_DIR:-$VAR_DIR}"
  export HOST="${HOST:-0.0.0.0}"
  export PORT="${PORT:-${SYNOPKG_PKGPORT:-21114}}"
  export DB_TYPE="${DB_TYPE:-sqlite}"

  log_msg "Starting RustDesk Console on port $PORT."
  if ! (cd "$RUNTIME_DIR" && "$NODE_BIN" dist/main.js migrate) >> "$LOG_FILE" 2>&1; then
    if [ -n "${SYNOPKG_TEMP_LOGFILE:-}" ] && [ -s "$LOG_FILE" ]; then
      tail -n 20 "$LOG_FILE" >> "$SYNOPKG_TEMP_LOGFILE" 2>/dev/null || true
    fi
    fail_message "RustDesk Console database migration failed. See $LOG_FILE for details."
    return 1
  fi

  (cd "$RUNTIME_DIR" && exec "$NODE_BIN" dist/main.js) >> "$LOG_FILE" 2>&1 &
  pid=$!
  if ! printf '%s\n' "$pid" > "$PID_FILE"; then
    kill -9 "$pid" 2>/dev/null || true
    fail_message "Failed to write PID file $PID_FILE."
    return 1
  fi

  sleep 1
  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$PID_FILE" 2>/dev/null || true
    if [ -n "${SYNOPKG_TEMP_LOGFILE:-}" ] && [ -s "$LOG_FILE" ]; then
      tail -n 20 "$LOG_FILE" >> "$SYNOPKG_TEMP_LOGFILE" 2>/dev/null || true
    fi
    fail_message "RustDesk Console failed to start. See $LOG_FILE for details."
    return 1
  fi

  log_msg "RustDesk Console started (PID $pid)."
  return 0
}

stop_service() {
  if [ ! -f "$PID_FILE" ]; then
    log_msg "RustDesk Console is not running."
    return 0
  fi

  pid="$(read_pid)" || {
    rm -f "$PID_FILE" 2>/dev/null || true
    log_msg "Removed empty or invalid PID file."
    return 0
  }

  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$PID_FILE" 2>/dev/null || true
    log_msg "RustDesk Console is not running; removed stale PID file."
    return 0
  fi

  log_msg "Stopping RustDesk Console (PID $pid)."
  kill -TERM "$pid" 2>/dev/null || true
  count=0
  while kill -0 "$pid" 2>/dev/null && [ "$count" -lt 20 ]; do
    sleep 1
    count=$((count + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    log_msg "RustDesk Console did not stop after 20 seconds; sending SIGKILL."
    kill -9 "$pid" 2>/dev/null || true
    count=0
    while kill -0 "$pid" 2>/dev/null && [ "$count" -lt 5 ]; do
      sleep 1
      count=$((count + 1))
    done
  fi

  if kill -0 "$pid" 2>/dev/null; then
    fail_message "Failed to stop RustDesk Console (PID $pid)."
    return 1
  fi
  rm -f "$PID_FILE" 2>/dev/null || true
  log_msg "RustDesk Console stopped."
  return 0
}

service_status() {
  if ! check_runtime; then
    return 150
  fi
  if [ ! -e "$PID_FILE" ]; then
    return 3
  fi
  if [ ! -r "$PID_FILE" ]; then
    return 4
  fi
  pid="$(read_pid)" || return 4
  if kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  return 1
}
