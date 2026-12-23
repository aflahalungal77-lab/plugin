# Universal AI File Manager

A JavaScript Cloudflare Worker REST API that securely queues file-management commands for an authenticated local Python agent.

## Architecture

ChatGPT / MCP client → Cloudflare Worker REST API → D1 command queue → local Python agent polls for work → agent executes permitted filesystem operations → agent posts results.

The Worker does **not** directly access the user's computer. A local agent must be installed and connected before file operations can complete.

## Stack

- Cloudflare Workers (JavaScript ES modules)
- Cloudflare D1
- REST API with JSON
- Local agent: Python (separate project/component)

## API authentication

All endpoints except `GET /api/health` require:

```http
Authorization: Bearer YOUR_API_KEY
Content-Type: application/json
```

Keep the API key private. Never commit it to Git.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/devices/register` | Register/update a device |
| GET | `/api/devices` | List devices |
| POST | `/api/devices/heartbeat` | Update device presence |
| POST | `/api/commands` | Queue an allowed agent command |
| GET | `/api/agent/commands?device_id=...` | Agent polls queued commands |
| POST | `/api/agent/response` | Agent submits command result |
| GET | `/api/commands/:id` | Read command status/result |
| POST | `/api/files/list` | Queue directory listing |
| POST | `/api/files/read` | Queue file read |
| PUT | `/api/files/edit` | Queue file edit |
| POST | `/api/files/create` | Queue file creation |
| DELETE | `/api/files/delete` | Queue file deletion (requires `confirm:true`) |
| POST | `/api/folders/create` | Queue folder creation |
| DELETE | `/api/folders/delete` | Queue folder deletion (requires `confirm:true`) |
| POST | `/api/files/rename` | Queue file rename |
| POST | `/api/folders/rename` | Queue folder rename |
| POST | `/api/archive/compress` | Queue ZIP compression |
| POST | `/api/archive/extract` | Queue ZIP extraction |

File endpoints return a command ID with HTTP 202. Poll `GET /api/commands/:id` for the final result.

## Local development and deployment

1. Create a D1 database named `universal-ai-file-manager-db` in your Cloudflare account.
2. Configure the D1 binding named `DB` in `cloudflare.config.ts` (the configured database name must match).
3. Apply `migrations/0001_initial.sql` to the local and remote D1 database using the Cloudflare CLI/database workflow.
4. Set the Worker secret `API_KEY` to a long random value using the Cloudflare secret-management command.
5. Run `npx cf dev` and test `GET /api/health`.
6. Deploy with `npx cf deploy`.

The exact D1 creation/migration commands depend on the Cloudflare account and CLI environment; do not deploy until the DB binding and migration are confirmed.

## Device registration example

```bash
curl -X POST "$BASE_URL/api/devices/register" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"ubuntu-laptop-01","name":"Aflah Laptop","platform":"linux"}'
```

## Command example

```bash
curl -X POST "$BASE_URL/api/files/read" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"deviceId":"ubuntu-laptop-01","path":"Documents/aflah.txt"}'
```

## Security notes

- The API key is required for all device and file-management routes.
- The local agent must enforce its own allowed-root directories and reject path traversal, symlinks escaping those roots, and unsafe archive extraction paths.
- The local agent should require user confirmation for destructive actions and overwrites.
- Use HTTPS only. Do not expose a local filesystem server directly to the public internet.
- This repository provides the Worker API; it does not include the local Python agent or ChatGPT MCP client yet.
