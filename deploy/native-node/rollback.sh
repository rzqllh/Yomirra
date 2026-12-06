#!/usr/bin/env bash
set -euo pipefail

BASE_DIR="/opt/yomirra"
ENV_FILE="/etc/yomirra/yomirra.env"
SERVICE_NAME="yomirra"
PORT="3000"
TARGET_RELEASE=""
CATALOG_SNAPSHOT=""
EXPECTED_CURRENT=""
PRODUCTION=0
CONFIRM_PRODUCTION=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: rollback.sh [options]

Rollback app release symlink and/or Redis catalog slot pointer safely.

Options:
  --base-dir <abs-path>        Deployment root (default: /opt/yomirra)
  --env-file <abs-path>        Runtime env file (default: /etc/yomirra/yomirra.env)
  --release <abs-path>         Specific release directory (default: /opt/yomirra/previous)
  --catalog-snapshot <64-hex>  Atomically roll Redis catalog pointer back to snapshot SHA-256
  --expected-current <64-hex>  Optional CAS guard requiring current pointer equals this SHA-256
  --production                 Allow touching production pointer key (requires --confirm-production)
  --confirm-production         Explicit confirmation when targeting production pointer key
  --service <name>             systemd service name (default: yomirra)
  --port <num>                 Loopback Next.js port (default: 3000)
  --dry-run                    Print planned rollback without mutating state
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-dir) BASE_DIR="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --release) TARGET_RELEASE="${2:-}"; shift 2 ;;
    --catalog-snapshot) CATALOG_SNAPSHOT="${2:-}"; shift 2 ;;
    --expected-current) EXPECTED_CURRENT="${2:-}"; shift 2 ;;
    --production) PRODUCTION=1; shift ;;
    --confirm-production) CONFIRM_PRODUCTION=1; shift ;;
    --service) SERVICE_NAME="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

[[ "$BASE_DIR" == /* ]] || { echo "Error: --base-dir must be absolute" >&2; exit 2; }
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "Error: --port must be numeric" >&2; exit 2; }

if [[ -n "$CATALOG_SNAPSHOT" && ! "$CATALOG_SNAPSHOT" =~ ^[a-f0-9]{64}$ ]]; then
  echo "Error: --catalog-snapshot must be 64 lowercase hex chars" >&2
  exit 2
fi
if [[ -n "$EXPECTED_CURRENT" && ! "$EXPECTED_CURRENT" =~ ^[a-f0-9]{64}$ ]]; then
  echo "Error: --expected-current must be 64 lowercase hex chars" >&2
  exit 2
fi

CURRENT_LINK="${BASE_DIR}/current"
PREVIOUS_LINK="${BASE_DIR}/previous"

read_env_value() {
  local key="$1"
  local file="$2"
  grep -E "^${key}=" "$file" | tail -n 1 | cut -d '=' -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true
}

if [[ -n "$CATALOG_SNAPSHOT" ]]; then
  [[ -f "$ENV_FILE" ]] || { echo "Error: $ENV_FILE required for Redis catalog pointer rollback" >&2; exit 1; }
  POINTER_KEY=$(read_env_value "YOMIRRA_CATALOG_POINTER_KEY" "$ENV_FILE")
  POINTER_KEY="${POINTER_KEY:-yomirra:catalog:active-snapshot:v1}"
  REDIS_URL_VAL=$(read_env_value "REDIS_URL" "$ENV_FILE")
  [[ -n "$REDIS_URL_VAL" ]] || { echo "Error: REDIS_URL missing in $ENV_FILE" >&2; exit 1; }

  if [[ "$POINTER_KEY" == "yomirra:catalog:active-snapshot:v1" ]]; then
    if [[ "$PRODUCTION" -ne 1 || "$CONFIRM_PRODUCTION" -ne 1 ]]; then
      echo "Error: Refusing production catalog pointer rollback without both --production and --confirm-production" >&2
      exit 1
    fi
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] Would atomically set Redis key ${POINTER_KEY} -> ${CATALOG_SNAPSHOT} (expected=${EXPECTED_CURRENT:-any})"
  else
    RESOLVE_DIR="$CURRENT_LINK"
    [[ -d "$RESOLVE_DIR" ]] || RESOLVE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
    (cd "$RESOLVE_DIR" && node --input-type=module -e '
      import Redis from "ioredis";
      const [redisUrl, key, target, expected] = process.argv.slice(1);
      const client = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
      const lua = `
        local cur = redis.call("GET", KEYS[1])
        if ARGV[2] ~= "" and cur ~= ARGV[2] then return 0 end
        redis.call("SET", KEYS[1], ARGV[1])
        return 1
      `;
      const ok = Number(await client.eval(lua, 1, key, target, expected || ""));
      await client.quit();
      if (ok !== 1) {
        console.error("CAS mismatch: current catalog pointer did not match --expected-current");
        process.exit(3);
      }
      console.log("Rolled back catalog pointer", key, "->", target);
    ' "$REDIS_URL_VAL" "$POINTER_KEY" "$CATALOG_SNAPSHOT" "$EXPECTED_CURRENT")
  fi
fi

if [[ -n "$TARGET_RELEASE" || ( -z "$CATALOG_SNAPSHOT" && -L "$PREVIOUS_LINK" ) ]]; then
  RESOLVED_TARGET="$TARGET_RELEASE"
  if [[ -z "$RESOLVED_TARGET" ]]; then
    RESOLVED_TARGET=$(readlink -f "$PREVIOUS_LINK")
  fi
  [[ "$RESOLVED_TARGET" == /* ]] || { echo "Error: rollback release path must be absolute" >&2; exit 2; }

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] Would repoint ${CURRENT_LINK} -> ${RESOLVED_TARGET} and restart ${SERVICE_NAME}"
  else
    [[ -d "$RESOLVED_TARGET" ]] || { echo "Error: target release directory does not exist: $RESOLVED_TARGET" >&2; exit 1; }
    ln -sfn "$RESOLVED_TARGET" "$CURRENT_LINK"
    systemctl restart "$SERVICE_NAME"
    curl -fsS "http://127.0.0.1:${PORT}/api/health/live" >/dev/null
    curl -fsS "http://127.0.0.1:${PORT}/api/health" | grep -q '"status":"ok"'
    echo "Rolled back app symlink ${CURRENT_LINK} -> ${RESOLVED_TARGET} (healthy)"
  fi
elif [[ -z "$CATALOG_SNAPSHOT" ]]; then
  echo "Error: neither --release / previous symlink nor --catalog-snapshot provided" >&2
  exit 2
fi
