> [!WARNING]
> **MosquitoBuddy is not approved for public or multi-user production use yet.** This branch is an engineering work-in-progress. The existing OAuth login is still single-owner, and the local agent still uses a deployment-wide agent key. Do not onboard other people, share credentials, or deploy this development branch to the live Worker/D1 database. The CI passing below validates the build and existing filesystem unit tests; it is not a tenant-isolation or penetration test.

# MosquitoBuddy

MosquitoBuddy is a Cloudflare Worker and local Python agent for managing files inside user-approved folders.

## Architecture

ChatGPT / MCP client → Cloudflare Worker REST API → D1 command queue → local Python agent polls for work → agent executes permitted filesystem operations → agent posts results.

The Worker does **not** directly access the user's computer. A local agent must be installed and connected before file operations can complete.

## Stack

- Cloudflare Workers (JavaScript ES modules)
- Cloudflare D1
- REST API with JSON
- Local agent: Python (separate project/component)

## Local Python agent

The `agent/` directory contains the cross-platform local agent, adapted as a safer reimplementation of the `athulweb/sample` MVP. It uses only the Python standard library. It supports list/read/create/edit/delete, create/delete folder, rename/move, file/directory size, and ZIP compress/extract. The original sample has a `compress-directory` route that calls a missing `compress_directory` function; this implementation provides ZIP archive compression instead.

**Connection model:** the Worker does not call `localhost` on the laptop. The local agent makes outbound HTTPS requests to the Worker, polls the D1 command queue, executes approved filesystem operations inside configured roots, and posts each result back.

Start here: [agent/README.md](agent/README.md).

Security defaults:
- Only configured folders are accessible (Documents, Downloads, Desktop by default when present).
- No arbitrary shell/code execution and no local inbound HTTP server.
- Path traversal and ZIP traversal are rejected.
- Reads are capped at 1 MB; archive entries are capped.
- Deletes require explicit confirmation in the Worker request.
- Create/rename/archive operations refuse to overwrite existing destinations.

The current prototype uses deployment-wide management and agent credentials. This is a single-owner development design, not an acceptable public multi-tenant credential model.

## API authentication

Authentication is separated by surface:

- Management REST endpoints currently use one deployment-wide `API_KEY`.
- Device registration, heartbeat, command polling and command responses currently use one deployment-wide `AGENT_API_KEY`.
- The `/mcp` endpoint uses OAuth 2.1, but its authorization identity is still the legacy single `owner` account.
- These mechanisms must be replaced with distinct account identities and per-device enrollment credentials before public release.
- `GET /api/health` is public and exposes no account data.

Keep all credentials private. Never commit them to Git.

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
| POST | `/api/files/size` | Queue file or directory size (`type: file` or `directory`) |
| POST | `/api/files/move` | Queue file or directory move (`type: file` or `directory`) |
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

## MCP endpoint

The Worker exposes a stateless MCP Streamable HTTP endpoint at `/mcp`.

- Authentication: OAuth 2.1 authorization-code flow with PKCE using Cloudflare Workers OAuth Provider.
- Owner sign-in: PBKDF2-hashed password, short-lived signed HttpOnly session cookie, login rate limiting, and explicit client-consent screen.
- Permissions: `mcp:read` and `mcp:write`. Each tool declares its required OAuth scope and the Worker enforces write access before queuing an operation.
- Tools: `list_devices`, `list_files`, `read_file`, `create_file`, `edit_file`, `delete_file`, `create_folder`, `delete_folder`, `rename_path`, `move_path`, `get_path_size`, `compress_zip`, `extract_zip`, and `get_command_status`.
- Operations return a `commandId`; the local agent executes the job and `get_command_status` returns its result.
- File overwrites and deletions require explicit confirmation, enforced by both the Worker tool schema and local filesystem layer.

Example endpoint:

```text
https://YOUR_WORKER_SUBDOMAIN.workers.dev/mcp
```

The Worker origin is also the OAuth issuer. It publishes protected-resource and authorization-server metadata, supports Client ID Metadata Documents, and requires owner sign-in and consent before issuing access tokens.

## Local development and deployment

**Do not follow the production deployment instructions below for the public-release branch.** They describe the existing single-owner prototype and point at the current production resources. Work on a separate staging Worker and D1 database until multi-user authentication, device enrollment, and cross-tenant tests are complete.



This repository uses Cloudflare's `cf` CLI (not Wrangler) because it was initialized with `cf init`.

### Guided production deployment (Ubuntu)

1. From the repository root, install dependencies and authenticate with your Cloudflare account:
   ```bash
   npm install
   npx cf auth login
   npx cf auth whoami
   ```
2. Run the deployment helper:
   ```bash
   bash scripts/deploy-production.sh
   ```
   It checks the configured D1 UUID, applies pending remote migrations, generates independent random secrets, asks for an owner password, uploads secrets as part of the deployment, and deploys with `--provision` so the OAuth KV binding can be created if missing. It then asks for the deployed Worker base URL, runs the public health check, and writes a private `agent/.env` for this laptop with Documents, Downloads and Desktop as the default allowed roots.
3. Install and start the local agent:
   ```bash
   cd agent
   bash install-linux.sh
   ```
   Check it with `systemctl --user status universal-ai-file-manager`.

The deployment helper does not print or commit generated secrets. It refuses to overwrite an existing `agent/.env` or `agent/.agent-key`; back up or remove an old agent credential file deliberately before rotating credentials. Never paste secrets into chat or GitHub issues.


1. Install dependencies:
   ```bash
   npm install
   ```
2. Sign in to Cloudflare:
   ```bash
   npx cf auth login
   ```
3. Create the production D1 database:
   ```bash
   npx cf d1 create --name universal-ai-file-manager-db
   ```
   Copy the database `uuid` returned by the command.
4. Open `cloudflare.config.ts` and add that UUID to the D1 binding:
   ```ts
   DB: bindings.d1({
     id: "PASTE_D1_DATABASE_UUID_HERE",
     name: "universal-ai-file-manager-db",
   }),
   ```
   Keep the binding name exactly `DB`, because the Worker code uses `env.DB`.
5. Apply the remote D1 migrations in numeric order. This creates the tables and records applied migrations:
   ```bash
   npx cf d1 migrations list ada09b65-f734-4ec8-940b-3b206adab239
   npx cf d1 migrations apply ada09b65-f734-4ec8-940b-3b206adab239
   ```
6. Generate separate secrets and a PBKDF2 owner-password hash. Use an owner password of at least 14 characters:
   ```bash
   API_KEY="$(openssl rand -hex 32)"
   AGENT_API_KEY="$(openssl rand -hex 32)"
   SESSION_SECRET="$(openssl rand -hex 32)"
   read -s -p "Owner password: " OWNER_PASSWORD; echo
   OWNER_PASSWORD_HASH="$(printf '%s' "$OWNER_PASSWORD" | node scripts/hash-owner-password.mjs)"
   unset OWNER_PASSWORD
   ```
7. Upload the secrets to the Worker without putting them in Git:
   ```bash
   printf '%s' "$API_KEY" | npx cf workers secrets update API_KEY --worker universal-ai-file-manager --type secret_text
   printf '%s' "$AGENT_API_KEY" | npx cf workers secrets update AGENT_API_KEY --worker universal-ai-file-manager --type secret_text
   printf '%s' "$OWNER_PASSWORD_HASH" | npx cf workers secrets update OWNER_PASSWORD_HASH --worker universal-ai-file-manager --type secret_text
   printf '%s' "$SESSION_SECRET" | npx cf workers secrets update SESSION_SECRET --worker universal-ai-file-manager --type secret_text
   unset API_KEY AGENT_API_KEY OWNER_PASSWORD_HASH SESSION_SECRET
   ```
   Deploy and let `cf` provision the OAuth KV binding:
   ```bash
   npm run build
   npx cf deploy --provision
   ```
8. Test the public health endpoint:
   ```bash
   curl https://universal-ai-file-manager.<YOUR_SUBDOMAIN>.workers.dev/api/health
   ```
   It should return JSON with `"status":"running"`.

For local development, apply migrations to the local D1 database with `npx cf d1 migrations apply ada09b65-f734-4ec8-940b-3b206adab239 --local`, then run `npm run dev`. Cloudflare `cf d1` commands target remote resources by default; `--local` is required for local migration state. Local secrets belong in the ignored `.dev.vars` file; do not commit it.

Do not deploy until the D1 UUID is correct, the remote schema is applied, and all four Worker secrets are configured. The Cloudflare account login and database UUID are account-specific, so they must be supplied from your own Cloudflare CLI session.

## Device registration example

```bash
curl -X POST "$BASE_URL/api/devices/register" \
  -H "Authorization: Bearer $AGENT_API_KEY" \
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

- The management REST API requires `API_KEY`; local-agent registration, heartbeat and polling require the separate `AGENT_API_KEY`.
- The local agent must enforce its own allowed-root directories and reject path traversal, symlinks escaping those roots, and unsafe archive extraction paths.
- The local agent enforces explicit confirmation for file overwrites and deletions.
- Use HTTPS only. Do not expose a local filesystem server directly to the public internet.
- The local Python agent is included in `agent/`; the authenticated MCP endpoint is `/mcp`.
