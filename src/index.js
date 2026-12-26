import { handleOAuthRequest } from "./oauth.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
  "access-control-allow-headers": "Authorization,Content-Type",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function error(message, status = 400) {
  return json({ success: false, error: message }, status);
}

function bearer(request) {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

async function authorized(request, env, secretName = "API_KEY") {
  const supplied = bearer(request);
  const expected = env[secretName] || "";
  if (!supplied || !expected) return false;
  const a = new TextEncoder().encode(supplied);
  const b = new TextEncoder().encode(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function bodyJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function validDeviceId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{2,100}$/.test(value);
}

const ALLOWED_ACTIONS = new Set([
  "list_files",
  "read_file",
  "edit_file",
  "create_file",
  "delete_file",
  "create_folder",
  "delete_folder",
  "rename_file",
  "rename_folder",
  "compress_zip",
  "extract_zip",
  "get_file_size",
  "get_directory_size",
  "move_file",
  "move_folder",
]);

async function enqueue(env, deviceId, action, payload = {}) {
  const device = await env.DB.prepare("SELECT id FROM devices WHERE id=?").bind(deviceId).first();
  if (!device) return null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO commands (id, device_id, action, payload_json, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)"
  ).bind(id, deviceId, action, JSON.stringify(payload), now).run();
  return { id, deviceId, action, status: "queued", createdAt: now };
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === "OPTIONS") return new Response(null, { status: 204, headers: JSON_HEADERS });

  if (path === "/" || path === "/api/health") {
    return json({
      success: true,
      name: "Universal AI File Manager API",
      status: "running",
      runtime: "Cloudflare Workers",
      language: "JavaScript",
      version: "1.0.0",
    });
  }

  const agentOnly = new Set(["/api/devices/register", "/api/devices/heartbeat", "/api/agent/commands", "/api/agent/response"]);
  const credentialName = agentOnly.has(path) ? "AGENT_API_KEY" : "API_KEY";
  if (!await authorized(request, env, credentialName)) return error("Unauthorized", 401);
  if (!env.DB) return error("Database binding DB is not configured", 503);

  if (path === "/api/devices/register" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.id) || typeof body.name !== "string" || typeof body.platform !== "string") {
      return error("Provide valid id, name and platform");
    }
    const now = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO devices (id, name, platform, status, last_seen, created_at)
      VALUES (?, ?, ?, 'online', ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, platform=excluded.platform,
        status='online', last_seen=excluded.last_seen
    `).bind(body.id, body.name.slice(0, 120), body.platform.slice(0, 40), now, now).run();
    return json({ success: true, device: { id: body.id, name: body.name, platform: body.platform, status: "online", lastSeen: now } }, 201);
  }

  if (path === "/api/devices" && method === "GET") {
    const result = await env.DB.prepare(
      "SELECT id, name, platform, status, last_seen AS lastSeen, created_at AS createdAt FROM devices ORDER BY last_seen DESC"
    ).all();
    return json({ success: true, devices: result.results || [] });
  }

  if (path === "/api/devices/heartbeat" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId)) return error("Valid deviceId is required");
    const now = new Date().toISOString();
    const result = await env.DB.prepare(
      "UPDATE devices SET status='online', last_seen=? WHERE id=?"
    ).bind(now, body.deviceId).run();
    if (!result.meta.changes) return error("Device not found", 404);
    return json({ success: true, lastSeen: now });
  }

  if (path === "/api/commands" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || !ALLOWED_ACTIONS.has(body.action)) {
      return error("Provide a valid deviceId and supported action");
    }
    const device = await env.DB.prepare("SELECT id FROM devices WHERE id=?").bind(body.deviceId).first();
    if (!device) return error("Device not found", 404);
    const command = await enqueue(env, body.deviceId, body.action, body.payload || {});
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/agent/commands" && method === "GET") {
    const deviceId = url.searchParams.get("device_id");
    if (!validDeviceId(deviceId)) return error("Valid device_id is required");
    const device = await env.DB.prepare("SELECT id FROM devices WHERE id=?").bind(deviceId).first();
    if (!device) return error("Device not found", 404);
    // Claim a batch atomically so two concurrent polls cannot execute the same command.
    const claimed = await env.DB.prepare(
      "UPDATE commands SET status='processing', started_at=? WHERE id IN (SELECT id FROM commands WHERE device_id=? AND status='queued' ORDER BY created_at ASC LIMIT 20) AND status='queued' RETURNING id, action, payload_json, created_at"
    ).bind(new Date().toISOString(), deviceId).all();
    const commands = claimed.results || [];
    return json({
      success: true,
      commands: commands.map(item => ({
        id: item.id,
        action: item.action,
        payload: JSON.parse(item.payload_json || "{}"),
        createdAt: item.created_at,
      })),
    });
  }

  if (path === "/api/agent/response" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || typeof body.commandId !== "string" || typeof body.deviceId !== "string") {
      return error("commandId and deviceId are required");
    }
    const command = await env.DB.prepare(
      "SELECT id, status FROM commands WHERE id=? AND device_id=?"
    ).bind(body.commandId, body.deviceId).first();
    if (!command) return error("Command not found", 404);
    if (command.status !== "processing") return error("Command is not awaiting a result", 409);
    const status = body.success === false ? "failed" : "completed";
    const now = new Date().toISOString();
    const update = await env.DB.prepare(
      "UPDATE commands SET status=?, result_json=?, completed_at=? WHERE id=? AND device_id=? AND status='processing'"
    ).bind(status, JSON.stringify(body.result ?? null), now, body.commandId, body.deviceId).run();
    if (!update.meta.changes) return error("Command result was already submitted", 409);
    await env.DB.prepare(
      "UPDATE devices SET status='online', last_seen=? WHERE id=?"
    ).bind(now, body.deviceId).run();
    return json({ success: true, commandId: body.commandId, status });
  }

  if (path.startsWith("/api/commands/") && method === "GET") {
    const id = path.slice("/api/commands/".length);
    if (!id) return error("Command ID is required");
    const item = await env.DB.prepare(
      "SELECT id, device_id AS deviceId, action, status, result_json, created_at AS createdAt, completed_at AS completedAt FROM commands WHERE id=?"
    ).bind(id).first();
    if (!item) return error("Command not found", 404);
    return json({ success: true, command: { ...item, result: item.result_json ? JSON.parse(item.result_json) : null, result_json: undefined } });
  }

  if (path === "/api/files/list" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string") return error("deviceId and path are required");
    const command = await enqueue(env, body.deviceId, "list_files", { path: body.path });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/read" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string") return error("deviceId and path are required");
    const command = await enqueue(env, body.deviceId, "read_file", { path: body.path });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/edit" && method === "PUT") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.content !== "string" || new TextEncoder().encode(body.content).length > 1_000_000 || body.confirm !== true) return error("deviceId, path, content and confirm:true are required");
    const command = await enqueue(env, body.deviceId, "edit_file", { path: body.path, content: body.content, confirmed: true });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/delete" && method === "DELETE") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || body.confirm !== true) return error("deviceId, path and confirm:true are required");
    const command = await enqueue(env, body.deviceId, "delete_file", { path: body.path, confirmed: true });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/folders/delete" && method === "DELETE") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || body.confirm !== true) return error("deviceId, path and confirm:true are required");
    const command = await enqueue(env, body.deviceId, "delete_folder", { path: body.path, confirmed: true });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/folders/create" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string") return error("deviceId and path are required");
    const command = await enqueue(env, body.deviceId, "create_folder", { path: body.path });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/create" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.content !== "string" || new TextEncoder().encode(body.content).length > 1_000_000) return error("deviceId, path and content (up to 1 MB) are required");
    const command = await enqueue(env, body.deviceId, "create_file", { path: body.path, content: body.content });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/rename" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.newPath !== "string") return error("deviceId, path and newPath are required");
    const command = await enqueue(env, body.deviceId, "rename_file", { path: body.path, newPath: body.newPath });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/folders/rename" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.newPath !== "string") return error("deviceId, path and newPath are required");
    const command = await enqueue(env, body.deviceId, "rename_folder", { path: body.path, newPath: body.newPath });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/size" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || !["file", "directory"].includes(body.type)) return error("deviceId, path and type:file|directory are required");
    const action = body.type === "file" ? "get_file_size" : "get_directory_size";
    const command = await enqueue(env, body.deviceId, action, { path: body.path });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/files/move" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.newPath !== "string" || !["file", "directory"].includes(body.type)) return error("deviceId, path, newPath and type:file|directory are required");
    const action = body.type === "file" ? "move_file" : "move_folder";
    const command = await enqueue(env, body.deviceId, action, { path: body.path, newPath: body.newPath });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/archive/compress" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || !Array.isArray(body.paths) || body.paths.length === 0 || typeof body.destination !== "string") return error("deviceId, paths and destination are required");
    const command = await enqueue(env, body.deviceId, "compress_zip", { paths: body.paths, destination: body.destination });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  if (path === "/api/archive/extract" && method === "POST") {
    const body = await bodyJson(request);
    if (!body || !validDeviceId(body.deviceId) || typeof body.path !== "string" || typeof body.destination !== "string") return error("deviceId, path and destination are required");
    const command = await enqueue(env, body.deviceId, "extract_zip", { path: body.path, destination: body.destination });
    if (!command) return error("Device not found", 404);
    return json({ success: true, command }, 202);
  }

  return error("Route not found", 404);
}

export default {
  async fetch(request, env, ctx) {
    try {
      const oauthResponse = await handleOAuthRequest(request, env, ctx);
      if (oauthResponse) return oauthResponse;
      return await handle(request, env, ctx);
    } catch (err) {
      console.error("Request error:", err);
      return error("Internal server error", 500);
    }
  },
};
