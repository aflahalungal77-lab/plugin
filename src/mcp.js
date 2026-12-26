import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";

const DEVICE_ID = /^[a-zA-Z0-9._-]{2,100}$/;
const WRITE_ACTIONS = new Set([
  "edit_file", "create_file", "delete_file", "create_folder", "delete_folder",
  "rename_file", "rename_folder", "compress_zip", "extract_zip", "move_file", "move_folder",
]);
const ACTIONS = new Set([
  "list_files", "read_file", "edit_file", "create_file", "delete_file",
  "create_folder", "delete_folder", "rename_file", "rename_folder",
  "compress_zip", "extract_zip", "get_file_size", "get_directory_size",
  "move_file", "move_folder",
]);

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

async function queue(db, ownerId, deviceId, action, payload, scopes) {
  if (!DEVICE_ID.test(deviceId || "")) throw new Error("A valid deviceId is required.");
  if (!ACTIONS.has(action)) throw new Error("Unsupported file operation.");
  if (WRITE_ACTIONS.has(action) && !scopes.includes("mcp:write")) throw new Error("This operation requires the mcp:write permission. Re-authorize and grant file-management write access.");
  const device = await db.prepare("SELECT id FROM devices WHERE id=? AND owner_id=?").bind(deviceId, ownerId).first();
  if (!device) throw new Error("Device not found. Start the local agent first.");
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await db.prepare(
    "INSERT INTO commands (id, device_id, action, payload_json, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)"
  ).bind(id, deviceId, action, JSON.stringify(payload), createdAt).run();
  return { commandId: id, deviceId, action, status: "queued", createdAt,
    nextStep: "Use get_command_status with this commandId to retrieve the result after the local agent processes it." };
}

function createServer(db) {
  const server = new McpServer({ name: "mosquitobuddy", version: "1.3.0" });
  const authProps = getMcpAuthContext()?.props || {};
  const ownerId = typeof authProps.userId === "string" ? authProps.userId : "";
  const scopes = Array.isArray(authProps.scope) ? authProps.scope : [];
  if (!ownerId) throw new Error("Authenticated account identity is missing.");
  const queueCommand = (deviceId, action, payload) => queue(db, ownerId, deviceId, action, payload, scopes);

  server.registerTool("list_devices", {
    description: "List computers connected to Universal AI File Manager. Use the deviceId from this result for file tools.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:read"] }] },
    inputSchema: z.object({}),
  }, async () => {
    const result = await db.prepare(
      "SELECT id, name, platform, status, last_seen AS lastSeen FROM devices WHERE owner_id=? ORDER BY last_seen DESC"
    ).bind(ownerId).all();
    return textResult({ devices: result.results || [] });
  });

  server.registerTool("list_files", {
    description: "List files and folders in a path on a connected computer. Paths are relative to the agent's approved folders.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:read"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string().default(".") }),
  }, async ({ deviceId, path }) => textResult(await queueCommand(deviceId, "list_files", { path })));

  server.registerTool("read_file", {
    description: "Read a UTF-8 text file from an approved folder. Reads are limited to 1 MB.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:read"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string() }),
  }, async ({ deviceId, path }) => textResult(await queueCommand(deviceId, "read_file", { path })));

  server.registerTool("create_file", {
    description: "Create a new text file. Existing files are never overwritten.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), content: z.string().max(1_000_000) }),
  }, async ({ deviceId, path, content }) => textResult(await queueCommand(deviceId, "create_file", { path, content })));

  server.registerTool("edit_file", {
    description: "Replace the text content of an existing file. This is destructive: ask the user first and require confirm=true before calling.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), content: z.string().max(1_000_000), confirm: z.literal(true) }),
  }, async ({ deviceId, path, content, confirm }) => textResult(await queueCommand(deviceId, "edit_file", { path, content, confirmed: confirm })));

  server.registerTool("delete_file", {
    description: "Delete a file from an approved folder. Requires confirm=true; ask the user before calling.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), confirm: z.literal(true) }),
  }, async ({ deviceId, path, confirm }) => textResult(await queueCommand(deviceId, "delete_file", { path, confirmed: confirm })));

  server.registerTool("create_folder", {
    description: "Create a folder inside an approved folder.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string() }),
  }, async ({ deviceId, path }) => textResult(await queueCommand(deviceId, "create_folder", { path })));

  server.registerTool("delete_folder", {
    description: "Delete a folder and its contents. Requires confirm=true; ask the user before calling.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), confirm: z.literal(true) }),
  }, async ({ deviceId, path, confirm }) => textResult(await queueCommand(deviceId, "delete_folder", { path, confirmed: confirm })));

  server.registerTool("rename_path", {
    description: "Rename a file or folder without overwriting an existing destination.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), newPath: z.string(), type: z.enum(["file", "folder"]) }),
  }, async ({ deviceId, path, newPath, type }) => textResult(await queueCommand(
    deviceId, type === "file" ? "rename_file" : "rename_folder", { path, newPath }
  )));

  server.registerTool("move_path", {
    description: "Move a file or folder to another location inside the configured approved folders. Existing destinations are not overwritten.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), newPath: z.string(), type: z.enum(["file", "folder"]) }),
  }, async ({ deviceId, path, newPath, type }) => textResult(await queueCommand(
    deviceId, type === "file" ? "move_file" : "move_folder", { path, newPath }
  )));

  server.registerTool("get_path_size", {
    description: "Get the size in bytes of a file or a directory.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:read"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), type: z.enum(["file", "directory"]) }),
  }, async ({ deviceId, path, type }) => textResult(await queueCommand(
    deviceId, type === "file" ? "get_file_size" : "get_directory_size", { path }
  )));

  server.registerTool("compress_zip", {
    description: "Compress one or more files/folders into a ZIP archive inside an approved folder.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), paths: z.array(z.string()).min(1).max(100), destination: z.string() }),
  }, async ({ deviceId, paths, destination }) => textResult(await queueCommand(
    deviceId, "compress_zip", { paths, destination }
  )));

  server.registerTool("extract_zip", {
    description: "Safely extract a ZIP archive into an approved folder. ZIP traversal and symlink entries are rejected.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:write"] }] },
    inputSchema: z.object({ deviceId: z.string(), path: z.string(), destination: z.string() }),
  }, async ({ deviceId, path, destination }) => textResult(await queueCommand(
    deviceId, "extract_zip", { path, destination }
  )));

  server.registerTool("get_command_status", {
    description: "Check a queued file operation and return its result when the local agent has completed it.",
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["mcp:read"] }] },
    inputSchema: z.object({ commandId: z.string().uuid() }),
  }, async ({ commandId }) => {
    const item = await db.prepare(
      "SELECT c.id, c.device_id AS deviceId, c.action, c.status, c.result_json, c.created_at AS createdAt, c.completed_at AS completedAt FROM commands c INNER JOIN devices d ON d.id=c.device_id WHERE c.id=? AND d.owner_id=?"
    ).bind(commandId, ownerId).first();
    if (!item) throw new Error("Command not found.");
    return textResult({
      commandId: item.id, deviceId: item.deviceId, action: item.action, status: item.status,
      result: item.result_json ? JSON.parse(item.result_json) : null,
      createdAt: item.createdAt, completedAt: item.completedAt,
    });
  });

  return server;
}

export function createMcpHandlerForEnv(env) {
  return createMcpHandler(() => createServer(env.DB), {
    route: "/mcp",
    responseMode: "json",
    legacy: "stateless",
  });
}
