#!/usr/bin/env bash
set -euo pipefail

ENVIRONMENT="staging"
BASE_DIR="/opt/yomirra"
ENV_FILE="/etc/yomirra/yomirra.env"
SERVICE_NAME="yomirra"
PORT="3000"
REF=""
REPO_URL=""
HEALTH_TIMEOUT=45
DRY_RUN=0
SKIP_INSTALL=0

usage() {
  cat <<'EOF'
Usage: deploy.sh --ref <git-ref-or-sha> [options]

Options:
  --staging               Deploy in staging mode (default; enforces staging pointer key)
  --production            Deploy in production mode
  --ref <ref>             Git branch, tag, or commit SHA to build and release (required)
  --repo-url <url>        Git remote URL when initializing /opt/yomirra/repo
  --base-dir <abs-path>   Deployment root (default: /opt/yomirra)
  --env-file <abs-path>   Runtime env file (default: /etc/yomirra/yomirra.env)
  --port <num>            Loopback Next.js port (default: 3000)
  --service <name>        systemd service name (default: yomirra)
  --health-timeout <sec>  Max seconds waiting for /api/health (default: 45)
  --skip-install          Reuse existing node_modules if matching lockfile
  --dry-run               Validate preconditions and print steps without mutating host
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --staging) ENVIRONMENT="staging"; shift ;;
    --production) ENVIRONMENT="production"; shift ;;
    --ref) REF="${2:-}"; shift 2 ;;
    --repo-url) REPO_URL="${2:-}"; shift 2 ;;
    --base-dir) BASE_DIR="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --service) SERVICE_NAME="${2:-}"; shift 2 ;;
    --health-timeout) HEALTH_TIMEOUT="${2:-}"; shift 2 ;;
    --skip-install) SKIP_INSTALL=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

[[ -n "$REF" ]] || { echo "Error: --ref is required" >&2; exit 2; }
[[ "$BASE_DIR" == /* ]] || { echo "Error: --base-dir must be absolute" >&2; exit 2; }
[[ "$ENV_FILE" == /* ]] || { echo "Error: --env-file must be absolute" >&2; exit 2; }
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "Error: --port must be numeric" >&2; exit 2; }
[[ "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || { echo "Error: --health-timeout must be numeric" >&2; exit 2; }

command -v node >/dev/null 2>&1 || { echo "Error: node is required (>=22)" >&2; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm is required (10.20.0)" >&2; exit 1; }
command -v git >/dev/null 2>&1 || { echo "Error: git is required" >&2; exit 1; }

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "Error: Node >= 22 required (found $(node -v))" >&2
  exit 1
fi

read_env_value() {
  local key="$1"
  local file="$2"
  grep -E "^${key}=" "$file" | tail -n 1 | cut -d '=' -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true
}

if [[ "$DRY_RUN" -eq 1 && ! -f "$ENV_FILE" ]]; then
  echo "[dry-run] Env file $ENV_FILE not present on local host; skipping live secret validation"
else
  [[ -f "$ENV_FILE" ]] || { echo "Error: missing env file $ENV_FILE" >&2; exit 1; }

  REDIS_VAL=$(read_env_value "REDIS_URL" "$ENV_FILE")
  PROXY_PROVIDER=$(read_env_value "TRUSTED_PROXY_PROVIDER" "$ENV_FILE")
  PROXY_SECRET=$(read_env_value "TRUSTED_PROXY_SECRET" "$ENV_FILE")
  IMAGE_SECRET=$(read_env_value "IMAGE_PROXY_SECRET" "$ENV_FILE")
  TURSO_RO_TOKEN=$(read_env_value "YOMIRRA_TURSO_READ_TOKEN" "$ENV_FILE")
  TURSO_STANDBY_RO_TOKEN=$(read_env_value "YOMIRRA_TURSO_STANDBY_READ_TOKEN" "$ENV_FILE")
  POINTER_KEY=$(read_env_value "YOMIRRA_CATALOG_POINTER_KEY" "$ENV_FILE")
  APP_URL=$(read_env_value "NEXT_PUBLIC_APP_URL" "$ENV_FILE")

  [[ -n "$REDIS_VAL" ]] || { echo "Error: REDIS_URL must be set in $ENV_FILE" >&2; exit 1; }
  [[ "$PROXY_PROVIDER" == "caddy" ]] || { echo "Error: TRUSTED_PROXY_PROVIDER must equal caddy" >&2; exit 1; }
  [[ ${#PROXY_SECRET} -ge 32 ]] || { echo "Error: TRUSTED_PROXY_SECRET must be >= 32 chars" >&2; exit 1; }
  [[ ${#IMAGE_SECRET} -ge 32 ]] || { echo "Error: IMAGE_PROXY_SECRET must be >= 32 chars" >&2; exit 1; }
  [[ -n "$APP_URL" ]] || { echo "Error: NEXT_PUBLIC_APP_URL must be set in $ENV_FILE" >&2; exit 1; }

  if [[ "$ENVIRONMENT" == "staging" ]]; then
    if [[ "$POINTER_KEY" != "yomirra:staging:catalog:active-snapshot:v1" ]]; then
      echo "Error: --staging requires YOMIRRA_CATALOG_POINTER_KEY=yomirra:staging:catalog:active-snapshot:v1 (never touch prod key)" >&2
      exit 1
    fi
  fi

  validate_ro_turso_jwt() {
    local token="$1"
    local label="$2"
    [[ -n "$token" ]] || return 0
    node -e '
      const t = process.argv[1];
      const parts = t.split(".");
      if (parts.length !== 3) process.exit(1);
      const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (claims.a !== "ro") process.exit(2);
    ' "$token" || { echo "Error: ${label} must carry claim a === ro" >&2; exit 1; }
  }
  validate_ro_turso_jwt "$TURSO_RO_TOKEN" "YOMIRRA_TURSO_READ_TOKEN"
  validate_ro_turso_jwt "$TURSO_STANDBY_RO_TOKEN" "YOMIRRA_TURSO_STANDBY_READ_TOKEN"
fi

RELEASES_DIR="${BASE_DIR}/releases"
REPO_DIR="${BASE_DIR}/repo"
CURRENT_LINK="${BASE_DIR}/current"
PREVIOUS_LINK="${BASE_DIR}/previous"
CACHE_DIR="${BASE_DIR}/cache"
TS=$(date -u +%Y%m%dT%H%M%SZ)

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] environment=${ENVIRONMENT} ref=${REF} base_dir=${BASE_DIR} port=${PORT}"
  echo "[dry-run] Would sync ${REPO_DIR}, extract release to ${RELEASES_DIR}/<sha>-${TS}, run pnpm install --frozen-lockfile && pnpm build, update ${PREVIOUS_LINK} and ${CURRENT_LINK}, restart ${SERVICE_NAME}, and probe http://127.0.0.1:${PORT}/api/health"
  exit 0
fi

mkdir -p "$RELEASES_DIR" "$CACHE_DIR"

if [[ ! -d "${REPO_DIR}/.git" ]]; then
  [[ -n "$REPO_URL" ]] || { echo "Error: --repo-url required on first deploy" >&2; exit 1; }
  git clone --no-checkout "$REPO_URL" "$REPO_DIR"
fi

git -C "$REPO_DIR" fetch --tags --prune origin
TARGET_SHA=$(git -C "$REPO_DIR" rev-parse --verify "${REF}^{commit}")
SHORT_SHA="${TARGET_SHA:0:8}"
RELEASE_DIR="${RELEASES_DIR}/${SHORT_SHA}-${TS}"

mkdir -p "$RELEASE_DIR"
git -C "$REPO_DIR" archive "$TARGET_SHA" | tar -x -C "$RELEASE_DIR"

pushd "$RELEASE_DIR" >/dev/null
export NEXT_PUBLIC_APP_URL="$(read_env_value "NEXT_PUBLIC_APP_URL" "$ENV_FILE")"
export XDG_CACHE_HOME="$CACHE_DIR"
export HF_HOME="${CACHE_DIR}/huggingface"

if [[ "$SKIP_INSTALL" -eq 0 ]]; then
  pnpm install --frozen-lockfile
fi
pnpm build

SEMANTIC_ENABLED="$(read_env_value "YOMIRRA_SEMANTIC_MODEL_ENABLED" "$ENV_FILE")"
if [[ "$SEMANTIC_ENABLED" == "yes" ]]; then
  node -e '
    import("@huggingface/transformers").then(async ({ env, pipeline }) => {
      env.cacheDir = process.env.HF_HOME;
      await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8" });
      console.log("Semantic model cache warm.");
    });
  '
fi
popd >/dev/null

if [[ "$(id -u)" -eq 0 ]] && id -u yomirra >/dev/null 2>&1; then
  chown -R yomirra:yomirra "$RELEASE_DIR" "$CACHE_DIR"
  [[ -d /var/log/yomirra ]] && chown -R yomirra:yomirra /var/log/yomirra
fi

if [[ -L "$CURRENT_LINK" ]]; then
  OLD_TARGET=$(readlink -f "$CURRENT_LINK")
  ln -sfn "$OLD_TARGET" "$PREVIOUS_LINK"
fi
ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"

systemctl daemon-reload
systemctl restart "$SERVICE_NAME"

DEADLINE=$((SECONDS + HEALTH_TIMEOUT))
HEALTH_OK=0
while [[ $SECONDS -lt $DEADLINE ]]; do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health/live" >/dev/null 2>&1 && \
     curl -fsS "http://127.0.0.1:${PORT}/api/health" | grep -q '"status":"ok"'; then
    HEALTH_OK=1
    break
  fi
  sleep 2
done

if [[ "$HEALTH_OK" -ne 1 ]]; then
  echo "Error: health check failed after ${HEALTH_TIMEOUT}s; rollback immediately with:" >&2
  echo "  ${RELEASE_DIR}/deploy/native-node/rollback.sh --base-dir ${BASE_DIR} --port ${PORT}" >&2
  exit 1
fi

echo "Deployed ${TARGET_SHA} (${ENVIRONMENT}) -> ${RELEASE_DIR}"
