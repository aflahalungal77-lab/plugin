#!/usr/bin/env bash
set -euo pipefail

UNIT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/universal-ai-file-manager.service"
systemctl --user disable --now universal-ai-file-manager.service 2>/dev/null || true
rm -f "$UNIT_FILE"
systemctl --user daemon-reload
echo "Agent service removed. Your .env file and approved folders were not changed."
