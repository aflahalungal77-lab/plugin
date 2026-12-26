# MosquitoBuddy — Security Audit

Audit date: 2026-12-26  
Audited ref: `mosquitobuddy-public-multitenant`  
Status: **Not approved for public release.** This is a source review, not a penetration test. The current branch now includes a first tenant-scoping foundation; the remaining authentication and agent credential blockers are still release-blocking.

## Executive summary

The current code is a useful single-owner prototype. It is not a multi-tenant service. Do not invite other users, publish the MCP endpoint, or reuse the current deployment credentials for a public release.

## Verified release blockers

### Critical — shared device namespace

The current schema in `migrations/0001_initial.sql` stores devices without an account/tenant identifier. Commands reference only `device_id`. There is no database-level ownership relationship.

### Critical — OAuth identity is hard-coded

In `src/oauth.js`, the login session payload and OAuth authorization use the literal subject `owner`. Every person who could sign in would therefore share one identity. This must become a unique account subject before multi-user access.

### Critical — MCP tools do not enforce tenant ownership

In `src/mcp.js`:
- `list_devices` selects every device.
- `queue` looks up a device using only its ID.
- `get_command_status` looks up a command using only its ID.

OAuth scopes distinguish read and write, but they do not provide account-level data isolation. A valid user's token is not currently tied to an individual device or command owner.

### Critical — the local agent credential is deployment-wide

In `src/index.js` and `agent/agent.py`, all agents use the same `AGENT_API_KEY`. The register, heartbeat, poll, and response routes authenticate that shared key but do not prove that the caller owns the requested device. Device IDs are identifiers, not credentials.

### High — management API uses one deployment-wide key

The `API_KEY` protects management and file-command REST routes. It is suitable only for the current trusted single-owner deployment. It is not an end-user authentication or tenant-isolation model.

### High — production resources are configured directly in source

`cloudflare.config.ts` currently points at the existing production D1 database and Worker name. Multi-tenant schema work must use a separate staging Worker and D1 database. Do not apply experimental migrations to the existing database.

## Positive safety foundations observed

- The local agent uses outbound HTTPS polling rather than exposing a local HTTP server.
- Filesystem access is restricted to configured roots (Documents, Downloads, Desktop by default when present).
- The filesystem layer has dedicated tests and documents path traversal and ZIP extraction protections.
- File reads and payloads have size limits.
- The MCP interface uses OAuth 2.1 and separates read/write scopes.
- Destructive operations have confirmation checks in the tool/agent flow.

These are useful foundations, but they do not compensate for missing tenant isolation.

## Changes made on the development branch after this audit

- Added `migrations/0003_device_tenant_ownership.sql`, which assigns existing devices to the legacy `owner` subject and adds an owner lookup index. This migration is for isolated staging only; do not apply it to the live database yet.
- Updated MCP device listing, device command enqueue, and command status retrieval to filter through the authenticated OAuth `userId` and device `owner_id`.
- Removed wildcard CORS headers and stopped answering unauthenticated browser preflight requests on the private REST API.
- Updated the repository README to prominently mark the product as a single-owner development prototype, explain the shared-key/OAuth limitations, and warn against using its legacy production deployment instructions for public release.

These changes are a foundation, not a completed multi-user release: the current OAuth login still hardcodes the `owner` subject, and local agents still share one deployment-wide API key. Do not onboard another account or deploy this branch to production yet.

## Required engineering work before public beta

1. Add accounts and explicit account ownership to devices and commands.
2. Replace the single-owner password with account-specific identity and secure account lifecycle.
3. Derive account identity only from validated OAuth token properties; never trust a model-supplied account ID.
4. Replace the global agent key with single-use device enrollment and unique, revocable per-device credentials.
5. Enforce ownership in every REST route, MCP query, command poll, command response, and status lookup.
6. Add audit events, credential revocation, expiry/cleanup for stale commands, and rate limits.
7. Add cross-tenant tests proving account A cannot list, queue, poll, or read account B's devices and commands.
8. Add integration tests for enrollment, heartbeat, queue execution, result retrieval, disconnect, and credential rotation.
9. Deploy only to an isolated staging Worker/D1 pair and run the complete test suite before considering migration.
10. Add a public onboarding flow, support/privacy/terms pages, reviewer demo account, and user-facing documentation.

## OpenAI public submission constraints

The current OpenAI plugin submission documentation requires a stable public HTTPS MCP endpoint, verified publisher identity, a package ZIP, successful connection/tool scanning, review information, and review approval before publication. Public remote MCP submissions do not accept fixed API keys or fixed bearer tokens as the user authentication model; use a supported OAuth flow for protected user data and write operations.

A plugin that manages files on users' own computers also needs an appropriate local-agent distribution and product review. Do not claim that the hosted Worker can directly browse a user's computer: the local agent must be installed, paired, online, and authorized.

## Release decision

**NO-GO** until all critical blockers above are fixed and the cross-tenant and end-to-end tests pass. No production D1 migration or public listing submission should happen before that gate.

## Sources reviewed

- `src/index.js`
- `src/mcp.js`
- `src/oauth.js`
- `migrations/0001_initial.sql`
- `migrations/0002_move_and_size_operations.sql`
- `agent/agent.py`
- `agent/filesystem.py`
- `agent/test_filesystem.py`
- `cloudflare.config.ts`
- OpenAI submission: https://developers.openai.com/plugins/deploy/submission
- OpenAI authentication: https://developers.openai.com/plugins/build/auth
- OpenAI MCP server requirements: https://developers.openai.com/plugins/build/mcp-server
