# MosquitoBuddy Public Release Plan

Status: engineering plan; not approved for public release.

## Product goal

MosquitoBuddy is a ChatGPT app and local desktop agent that lets each user connect their own computer and manage files only inside folders they explicitly approve.

## Current implementation audit

The current repository is a single-owner prototype, not a safe multi-user public service yet:

- The D1 `devices` table has no owner/user identifier.
- The `commands` table is associated with a device, but devices are not tenant-scoped.
- MCP device listing and command lookup query the shared tables without filtering by an authenticated user.
- OAuth authorization currently completes with the hard-coded subject `owner`.
- The local agent uses one deployment-wide `AGENT_API_KEY`, rather than a per-user/per-device credential.
- REST management routes use a deployment-wide `API_KEY`.
- The existing local agent is configured for one laptop and should not be treated as a public onboarding flow.

These are release blockers. Do not expose the current deployment to public users or distribute the current agent credentials.

## Required target architecture

### Identity and tenant isolation

- Every person has a distinct account identity.
- Every device belongs to exactly one account.
- Every queued command belongs to a device and account.
- Every MCP tool obtains the account identity from the validated OAuth token; it must never accept an account/user ID supplied by the model as authority.
- Every database query for devices, commands, and results is scoped to that authenticated account.
- Cross-account access tests must prove that one account cannot enumerate devices, read command results, or queue work for another account.

### Device enrollment

- Replace the global agent key with a short-lived, single-use enrollment flow.
- The signed-in user explicitly creates an enrollment request.
- The local agent redeems the one-time code and receives a unique revocable device credential.
- Store only a secure hash of the device credential where practical.
- Device credentials are scoped to one device and support rotation/revocation.
- Heartbeats and command polling authenticate the device and verify ownership.

### Filesystem safety

- Keep the approved-root allowlist; never default to the entire home directory or filesystem.
- Show the exact folders and permissions before pairing.
- Keep reads bounded and reject path traversal and symlink escapes.
- Require explicit user confirmation for overwrites and destructive operations.
- Add audit records for file operations without storing file contents unnecessarily.
- Provide disconnect/revoke controls that immediately stop future commands.

### MCP and ChatGPT app

- Use OAuth authorization code with PKCE and a distinct account subject per user.
- Ensure refresh-token and revocation behavior is tested.
- Provide accurate tool descriptions, schemas, read/write annotations, and confirmation semantics.
- Test with MCP Inspector and in ChatGPT before packaging.
- Package the remote MCP connection in the public plugin package only after the service is multi-tenant and reviewed.

### Public directory readiness

- Public HTTPS MCP endpoint with stable URL.
- Plugin package containing root `plugin.json` and `mcp.json` plus any bundled skills/assets.
- Verified developer identity, support contact, privacy policy, terms, and accurate listing metadata.
- A fully featured demo account with safe sample data for review, if required by the submission flow.
- Security, privacy, abuse, and cross-tenant isolation tests.
- Submission through the OpenAI plugin directory; publication is subject to review and is not guaranteed.

## Implementation milestones

1. Add tenant/account schema and migration with a safe strategy for existing owner data.
2. Implement per-account sign-in and OAuth identity; remove the hard-coded owner subject.
3. Implement per-device enrollment, credentials, ownership checks, and revocation.
4. Scope every REST/MCP/agent query and response to the correct account/device.
5. Add automated unit, integration, and cross-tenant security tests.
6. Add onboarding UI and Linux/macOS/Windows agent setup.
7. Add public plugin package, privacy/terms/support pages, demo environment, and release documentation.
8. Deploy to a separate staging Worker/database; run full end-to-end tests before any production migration.
9. Submit the reviewed package to the OpenAI directory.

## Safety rule for releases

Do not run a destructive migration against the current production D1 database as part of development. Use a separate staging Worker and D1 database until migration, tenant-isolation, OAuth, and end-to-end tests pass.

## Official OpenAI references

- Plugin submission: https://developers.openai.com/plugins/deploy/submission
- Plugin guidelines: https://developers.openai.com/plugins/plugin-guidelines
- Connect and test: https://developers.openai.com/plugins/deploy/connect-chatgpt
- Package a plugin: https://developers.openai.com/plugins/build/plugins
- App developer terms: https://openai.com/policies/developer-apps-terms/
