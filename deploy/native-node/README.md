# Yomirra Native Node Replacement Kit (Rp0)

Turnkey systemd + Caddy + Node 22 deployment kit for self-hosting Yomirra's comic catalog, reader proxy, Redis coordination, and local CPU semantic retrieval on an Always Free host (such as Oracle Cloud Infrastructure `VM.Standard.A1.Flex`) while keeping Vercel strictly as an optional legacy hostname redirect.

## 1. Host Prerequisites & Free-Tier Guardrails

* **Target OS / Arch**: Ubuntu 24.04 LTS or Debian 12+ (`arm64` / `x86_64`).
* **Runtime**: Node.js `>= 22.x` (`24.x` supported) and `pnpm@10.20.0` (matches `packageManager` in root `package.json`).
* **Local Coordination Store**: Redis `7.2+` (or Garnet with Lua enabled) bound strictly to `127.0.0.1:6379`.
* **Reverse Proxy**: Caddy 2.x terminating TLS and forwarding **only** loopback traffic (`127.0.0.1:3000`) to Next.js.
* **Ingress Firewall**: Allow only `80/tcp` and `443/tcp` externally. Never expose Next.js (`:3000`) or Redis (`:6379`) on public interfaces.
* **OCI Idle Reclamation Caution**: OCI Always Free compute instances may be reclaimed if CPU/network/memory utilization remains below idle thresholds for consecutive days; keep normal health/incremental traffic or documented keepalive within Always Free budgets (`10 TB/mo` outbound, `200 GB` block volume across instances).

## 2. Environment Configuration (`/etc/yomirra/`)

Create `/etc/yomirra/yomirra.env` (`chmod 640 root:yomirra`) and `/etc/yomirra/caddy.env` (`chmod 600 root:root`). Never commit real secrets to Git or store tokens inside Redis keys.

Required variables in `/etc/yomirra/yomirra.env` (see `.env.example` for full schema):

| Variable | Purpose | Staging Value / Constraint |
|---|---|---|
| `NODE_ENV` | Runtime mode | `production` |
| `NEXT_PUBLIC_APP_URL` | Canonical origin (set at build time too) | `https://staging.yomirra.web.id` (or `https://www.yomirra.web.id` in prod) |
| `REDIS_URL` | Local Redis connection | `redis://127.0.0.1:6379` |
| `IMAGE_PROXY_SECRET` | Image proxy HMAC signing secret | Random `>= 32` characters |
| `TRUSTED_PROXY_PROVIDER` | Trusted proxy parser selector | `caddy` |
| `TRUSTED_PROXY_SECRET` | Shared secret verified against `x-yomirra-proxy-secret` | Random `>= 32` hex characters (must match `caddy.env`) |
| `YOMIRRA_UNIFIED_CATALOG_MODE` | Catalog query engine mode | `active` |
| Third-party metadata setting | Enable only after [verifying permission to use the data](../../docs/REFERENCE_LICENSING_REVIEW.md) | `permitted` |
| `YOMIRRA_TURSO_FREE_CONFIRMED` | Rp0 Turso free-tier gate | `yes` |
| `YOMIRRA_TURSO_POINTER_ENABLED` | Enable dual-slot atomic switching | `yes` |
| `YOMIRRA_CATALOG_POINTER_KEY` | Redis active snapshot pointer key | **Staging must use** `yomirra:staging:catalog:active-snapshot:v1` |
| `YOMIRRA_TURSO_URL`, `READ_TOKEN`, `NAMESPACE`, `SNAPSHOT` | Primary slot (e.g. `yv3stage_a_`) | Token **must** carry claim `a === "ro"` |
| `YOMIRRA_TURSO_STANDBY_*` | Standby slot (e.g. `yv3stage_b_`) | Distinct namespace/origin & `a === "ro"` token |
| `YOMIRRA_SEMANTIC_MODEL_ENABLED` | Local CPU semantic discovery (`Xenova/multilingual-e5-small` q8) | `yes` |

Create `/etc/yomirra/caddy.env`:

```sh
YOMIRRA_STAGING_DOMAIN=staging.yomirra.web.id
YOMIRRA_APEX_DOMAIN=yomirra.web.id
YOMIRRA_PROD_DOMAIN=www.yomirra.web.id
YOMIRRA_TRUSTED_PROXY_SECRET=<same-secret-as-yomirra.env>
```

## 3. Initial Host Provisioning

```sh
sudo useradd --system --home /opt/yomirra --shell /usr/sbin/nologin yomirra
sudo mkdir -p /opt/yomirra/releases /opt/yomirra/cache /etc/yomirra /var/log/yomirra
sudo chown -R yomirra:yomirra /opt/yomirra /var/log/yomirra

sudo cp deploy/native-node/yomirra.service /etc/systemd/system/yomirra.service
# For staging:
sudo cp deploy/native-node/Caddyfile.staging /etc/caddy/Caddyfile
# Ensure systemd caddy.service includes EnvironmentFile=/etc/yomirra/caddy.env
sudo systemctl daemon-reload
sudo systemctl enable --now redis-server yomirra caddy
```

## 4. Deploy, Verify & Rollback

### Staging Deploy (Zero Touch to Production)
```sh
sudo ./deploy/native-node/deploy.sh \
  --staging \
  --repo-url https://github.com/rzqllh/Yomirra.git \
  --ref feat/yomirra-final-integration
```

Run the live staging verification suite (from repo root):
```sh
node scripts/verify-staging-host.mjs \
  --base-url https://staging.yomirra.web.id \
  --out artifacts/staging-verify.json
```

### Instant Rollback (Release or Catalog Pointer)
* **Application release rollback** (`/opt/yomirra/previous` -> `/opt/yomirra/current`):
  ```sh
  sudo ./deploy/native-node/rollback.sh --base-dir /opt/yomirra
  ```
* **Catalog snapshot pointer rollback (CAS via Redis)**:
  ```sh
  sudo ./deploy/native-node/rollback.sh \
    --catalog-snapshot <slot-a-64-hex> \
    --expected-current <slot-b-64-hex>
  ```
  (Production key `yomirra:catalog:active-snapshot:v1` additionally requires both `--production --confirm-production`.)

## 5. Legacy `yomirra.vercel.app` Redirect Continuity

Do not immediately release ownership of `yomirra.vercel.app`. After cutover to `www.yomirra.web.id` is owner-approved and verified, deploy `deploy/native-node/vercel-legacy-redirect/vercel.json` to the Vercel project so legacy bookmarks receive permanent `308` redirects preserving full path and query strings without consuming origin compute.
