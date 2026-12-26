#!/usr/bin/env bash
set -euo pipefail

AGENT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$AGENT_DIR/.env"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_FILE="$UNIT_DIR/universal-ai-file-manager.service"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required." >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  cp "$AGENT_DIR/.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "Created $ENV_FILE. Edit it with your Worker URL, agent key, device ID and allowed folders, then run this script again."
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

if [[ "${PLUGIN_API_URL:-}" != https://* ]]; then
  echo "PLUGIN_API_URL must be an HTTPS Worker URL." >&2
  exit 1
fi
if [[ -z "${PLUGIN_AGENT_API_KEY:-}" || "$PLUGIN_AGENT_API_KEY" == "replace-with-your-agent-api-key" ]]; then
  echo "Set PLUGIN_AGENT_API_KEY in $ENV_FILE." >&2
  exit 1
fi

chmod 600 "$ENV_FILE"
python3 -m venv "$AGENT_DIR/.venv"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Universal AI File Manager local agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$AGENT_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$AGENT_DIR/.venv/bin/python $AGENT_DIR/agent.py
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
UMask=0077

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now universal-ai-file-manager.service
echo "Agent service installed and started."
echo "Status: systemctl --user status universal-ai-file-manager"
echo "Logs:   journalctl --user -u universal-ai-file-manager -f"
