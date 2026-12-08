#!/usr/bin/env bash
# Starts the mock services (port 4010) and a local n8n (port 5678). Everything stays on this machine.
set -e
cd "$(dirname "$0")"
ROOT="$(pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 24 or newer is required. Install it, then run: npm install" >&2
  exit 1
fi
NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "n8n 2.50.8 needs Node.js 24 or newer. This shell is using $(node -v) ($(command -v node))." >&2
  exit 1
fi
if [ ! -x "$ROOT/node_modules/.bin/n8n" ]; then
  echo "n8n is not installed. From this directory run: npm install" >&2
  exit 1
fi

mkdir -p run
export N8N_USER_FOLDER="$ROOT/runtime/n8n-data"
export N8N_PORT=5678
export N8N_HOST=127.0.0.1
export N8N_LISTEN_ADDRESS=127.0.0.1
export N8N_SECURE_COOKIE=false
export N8N_DIAGNOSTICS_ENABLED=false
export N8N_VERSION_NOTIFICATIONS_ENABLED=false
export N8N_PERSONALIZATION_ENABLED=false
export N8N_HIRING_BANNER_ENABLED=false
export N8N_TEMPLATES_ENABLED=false
# Lets the workflow read ANTHROPIC_API_KEY with $env. Leave the key unset to use the deterministic AI mock.
export N8N_BLOCK_ENV_ACCESS_IN_NODE=false
export N8N_RUNNERS_ENABLED=true
# Random local secrets are generated once and kept in .local/ (git-ignored). Nothing here leaves the machine.
mkdir -p .local
if [ ! -f .local/secrets.env ]; then
  printf 'N8N_RUNNERS_AUTH_TOKEN=%s\nN8N_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 24)" > .local/secrets.env
fi
set -a; . .local/secrets.env; set +a
export EXECUTIONS_DATA_SAVE_ON_SUCCESS=all
export EXECUTIONS_DATA_SAVE_ON_ERROR=all
export WEBHOOK_URL="http://127.0.0.1:5678/"
export N8N_WEBHOOK_URL="http://127.0.0.1:5678/"

# n8n answers 200 with "n8n is starting up" before the API is ready. Wait for real JSON.
n8n_ready() {
  local body
  body="$(curl -fs http://127.0.0.1:5678/rest/settings 2>/dev/null || true)"
  printf '%s' "$body" | grep -q '"settingsMode"'
}

if ! curl -fs http://127.0.0.1:4010/health >/dev/null 2>&1; then
  nohup node mock-server/server.js > run/mock-server.log 2>&1 &
  echo $! > run/mock-server.pid
fi
if ! n8n_ready; then
  nohup "$ROOT/node_modules/.bin/n8n" start > run/n8n.log 2>&1 &
  echo $! > run/n8n.pid
fi
for i in $(seq 1 90); do
  n8n_ready && curl -fs http://127.0.0.1:4010/health >/dev/null 2>&1 && break
  sleep 2
done
if ! n8n_ready || ! curl -fs http://127.0.0.1:4010/health >/dev/null 2>&1; then
  echo "n8n or the mock server did not become ready. See run/n8n.log and run/mock-server.log." >&2
  exit 1
fi
echo "n8n:  http://127.0.0.1:5678"
echo "mock: http://127.0.0.1:4010"
