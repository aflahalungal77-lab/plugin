#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CONFIG_FILE="$ROOT_DIR/cloudflare.config.ts"
HASH_SCRIPT="$ROOT_DIR/scripts/hash-owner-password.mjs"
AGENT_ENV="$ROOT_DIR/agent/.env"
AGENT_KEY_FILE="$ROOT_DIR/agent/.agent-key"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js and npm are required." >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "OpenSSL is required to generate independent secrets." >&2
  exit 1
fi

echo "==> Installing project dependencies"
npm install

echo "==> Checking Cloudflare CLI authentication"
npx cf auth whoami >/dev/null || {
  echo "Sign in first with: npx cf auth login" >&2
  exit 1
}

DB_ID="$(sed -nE 's/.*id: "([0-9a-fA-F-]{36})".*/\1/p' "$CONFIG_FILE" | head -n1)"
if [[ ! "$DB_ID" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$ ]]; then
  echo "Could not find a valid D1 database UUID in cloudflare.config.ts." >&2
  exit 1
fi

echo "==> Applying pending D1 migrations to database $DB_ID"
npx cf d1 migrations list "$DB_ID"
npx cf d1 migrations apply "$DB_ID"

echo
echo "Create a strong owner password (at least 14 characters)."
read -rsp "Owner password: " OWNER_PASSWORD
echo
if (( ${#OWNER_PASSWORD} < 14 )); then
  unset OWNER_PASSWORD
  echo "Password must contain at least 14 characters." >&2
  exit 1
fi

API_KEY="$(openssl rand -hex 32)"
AGENT_API_KEY="$(openssl rand -hex 32)"
SESSION_SECRET="$(openssl rand -hex 32)"
OWNER_PASSWORD_HASH="$(printf '%s' "$OWNER_PASSWORD" | node "$HASH_SCRIPT")"
unset OWNER_PASSWORD

SECRETS_FILE="$(mktemp "$ROOT_DIR/.production-secrets.XXXXXX")"
chmod 600 "$SECRETS_FILE"
cleanup() {
  unset API_KEY AGENT_API_KEY SESSION_SECRET OWNER_PASSWORD_HASH
  rm -f "$SECRETS_FILE"
}
trap cleanup EXIT

{
  printf 'API_KEY=%s\n' "$API_KEY"
  printf 'AGENT_API_KEY=%s\n' "$AGENT_API_KEY"
  printf 'OWNER_PASSWORD_HASH=%s\n' "$OWNER_PASSWORD_HASH"
  printf 'SESSION_SECRET=%s\n' "$SESSION_SECRET"
} > "$SECRETS_FILE"

echo "==> Building and deploying Worker; Cloudflare will provision the OAuth KV binding if needed"
npm run build
npx cf deploy --provision --secrets-file "$SECRETS_FILE"

echo
echo "==> Deployment command completed."
read -rp "Paste the Worker base URL shown by Cloudflare (https://...workers.dev): " BASE_URL
BASE_URL="${BASE_URL%/}"
DEVICE_ID="$(hostname | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9._-' '-')-$(openssl rand -hex 3)"
DEVICE_NAME="$(hostname)"

if [[ "$BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ && "$BASE_URL" != *YOUR_WORKER* ]]; then
  cat > "$AGENT_ENV" <<EOF
PLUGIN_API_URL="$BASE_URL"
PLUGIN_AGENT_API_KEY="$AGENT_API_KEY"
PLUGIN_DEVICE_ID="$DEVICE_ID"
PLUGIN_DEVICE_NAME="$DEVICE_NAME"
PLUGIN_ALLOWED_ROOTS="$HOME/Documents:$HOME/Downloads:$HOME/Desktop"
PLUGIN_POLL_SECONDS="3"
EOF
  chmod 600 "$AGENT_ENV"
  echo "Created agent/.env with the device credential and approved default folders."
  echo "==> Checking public health endpoint"
  curl --fail --silent --show-error "$BASE_URL/api/health"
  echo
  echo "Next: cd agent && bash install-linux.sh"
else
  printf '%s' "$AGENT_API_KEY" > "$AGENT_KEY_FILE"
  chmod 600 "$AGENT_KEY_FILE"
  echo "Worker URL was not valid. Agent key saved privately in agent/.agent-key."
  echo "Set PLUGIN_API_URL in agent/.env before installing the local agent."
  exit 2
fi

echo "==> Checking public health endpoint"
curl --fail --silent --show-error "$BASE_URL/api/health"
echo
echo
echo "Deployment and public health check completed."

DEVICE_ID="$(hostname | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9._-' '-')-$(openssl rand -hex 3)"
DEVICE_NAME="$(hostname)"
if [[ "$BASE_URL" == https://* && "$BASE_URL" != *YOUR_WORKER* ]]; then
  cat > "$AGENT_ENV" <<EOF
PLUGIN_API_URL="$BASE_URL"
PLUGIN_AGENT_API_KEY="$AGENT_API_KEY"
PLUGIN_DEVICE_ID="$DEVICE_ID"
PLUGIN_DEVICE_NAME="$DEVICE_NAME"
PLUGIN_ALLOWED_ROOTS="$HOME/Documents:$HOME/Downloads:$HOME/Desktop"
PLUGIN_POLL_SECONDS="3"
EOF
  chmod 600 "$AGENT_ENV"
  echo "Created agent/.env with the device credential and approved default folders."
  echo "Next: cd agent && bash install-linux.sh"
else
  printf '%s' "$AGENT_API_KEY" > "$AGENT_KEY_FILE"
  chmod 600 "$AGENT_KEY_FILE"
  echo "Worker URL was not verified. Agent key saved privately in agent/.agent-key."
  echo "Set PLUGIN_API_URL in agent/.env before installing the local agent."
fi
