#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MEDIA_DIR="${GFLOW_CLI_OUTPUT_DIR:-${ROOT_DIR}/data/media}"
PORT="${GFLOW_PORT:-8000}"
HOST="${GFLOW_HOST:-127.0.0.1}"

mkdir -p "${MEDIA_DIR}" "${MEDIA_DIR}/generated" "${MEDIA_DIR}/uploads"

export GFLOW_CLI_OUTPUT_DIR="${MEDIA_DIR}"
export GFLOW_CLI_MCP_INPUT_DIRS="${MEDIA_DIR}"
export GFLOW_CLI_AGENT_CENTRIC_COMPOSER="${GFLOW_CLI_AGENT_CENTRIC_COMPOSER:-1}"

echo "[gflow:serve] output/input dir: ${MEDIA_DIR}"
echo "[gflow:serve] listening on http://${HOST}:${PORT}/mcp"

exec "${GFLOW_BIN:-gflow}" serve --host "${HOST}" --port "${PORT}" "$@"
