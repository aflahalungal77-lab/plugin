import {
  AuthorizationError,
  OAuthAuthorizationServer,
  OAuthResourceServer,
  insufficientScope,
} from "@cloudflare/workers-oauth-provider";
import { createMcpHandlerForEnv } from "./mcp.js";

const SCOPES = ["mcp:read", "mcp:write"];
const SESSION_COOKIE = "__Host-uafm_owner";
const SESSION_SECONDS = 30 * 60;
const PBKDF2_ITERATIONS = 310_000;
const encoder = new TextEncoder();

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function html(body, status = 200, headers = {}) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Universal AI File Manager</title><style>
  :root{color-scheme:light;font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:#f5f7f4;color:#172019}
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
  main{width:min(100%,440px);background:white;border:1px solid #e1e8df;border-radius:18px;padding:28px;box-shadow:0 16px 50px #152b1710}
  h1{font-size:22px;letter-spacing:-.03em;margin:0 0 8px}p{color:#59665b;line-height:1.55;font-size:14px}
  label{display:block;font-size:13px;font-weight:600;margin:16px 0 7px}
  input[type=password]{width:100%;padding:12px 13px;border:1px solid #d5ded4;border-radius:10px;font:inherit}
  button{border:0;border-radius:10px;background:#426b45;color:white;font:inherit;font-weight:650;padding:12px 16px;cursor:pointer;margin-top:18px}
  button.secondary{background:#edf2ec;color:#263c29;margin-left:8px}
  .scope{display:flex;align-items:center;gap:9px;margin:12px 0;font-size:14px}
  .scope input{accent-color:#426b45}.muted{font-size:12px;color:#718071}
  .error{color:#a52d2d;font-size:13px}
  </style></head><body><main>${body}</main></body></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...headers,
    },
  });
}

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid password hash configuration");
  return Uint8Array.from(value.match(/.{2}/g), pair => parseInt(pair, 16));
}

function base64url(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

async function createSession(secret) {
  const payload = base64url(JSON.stringify({ sub: "owner", exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS }));
  return `${payload}.${base64url(await hmac(payload, secret))}`;
}

async function hasSession(request, secret) {
  const cookie = request.headers.get("cookie") || "";
  const pair = cookie.split(";").map(value => value.trim()).find(value => value.startsWith(SESSION_COOKIE + "="));
  if (!pair) return false;
  const token = pair.slice(SESSION_COOKIE.length + 1);
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return false;
  try {
    const expected = await hmac(payload, secret);
    const actual = fromBase64url(signature);
    if (expected.length !== actual.length) return false;
    let difference = 0;
    for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
    if (difference !== 0) return false;
    const data = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    return data.sub === "owner" && Number(data.exp) > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

async function verifyOwnerPassword(password, encodedHash) {
  const [saltHex, hashHex, extra] = String(encodedHash || "").split(":");
  if (!saltHex || !hashHex || extra) throw new Error("OWNER_PASSWORD_HASH is not configured correctly");
  const salt = hexToBytes(saltHex);
  const expected = hexToBytes(hashHex);
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const actual = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, material, expected.length * 8
  ));
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual[i] ^ expected[i];
  return difference === 0;
}

async function checkLoginLimit(env, ip) {
  const key = `owner-login:${ip || "unknown"}`;
  const count = Number(await env.OAUTH_KV.get(key) || "0");
  if (count >= 5) return { allowed: false, key };
  await env.OAUTH_KV.put(key, String(count + 1), { expirationTtl: 900 });
  return { allowed: true, key };
}

function loginPage(action, message = "") {
  return html(`<h1>Sign in to your file manager</h1><p>Authenticate as the device owner before authorizing an AI client.</p>
  ${message ? `<p class="error">${escapeHtml(message)}</p>` : ""}
  <form method="post" action="${escapeHtml(action)}">
    <input type="hidden" name="action" value="login">
    <label for="password">Owner password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
    <button type="submit">Continue</button>
  </form><p class="muted">This password is only used to sign in to your own file manager.</p>`);
}

function consentPage(details, handle) {
  const client = escapeHtml(details.clientName);
  const domain = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "This app registered itself; its publisher domain is not verified.";
  const scopes = details.scope.map(scope =>
    `<label class="scope"><input type="checkbox" name="scope" value="${escapeHtml(scope)}" checked> ${escapeHtml(scope)}</label>`
  ).join("");
  return `<h1>Allow ${client} to access your files?</h1>
  <p>${domain} Access tokens will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
  ${details.redirectIsLoopback ? "<p class='error'>This app will receive access on your computer. Continue only if you started this sign-in.</p>" : ""}
  <p>Review the permissions carefully. Read access lets the assistant list and read approved files. Write access lets it create, edit, move and delete files within your approved folders.</p>
  <form method="post" action="/authorize">
    <input type="hidden" name="handle" value="${escapeHtml(handle)}">
    ${scopes}
    <button name="decision" value="approve" type="submit">Allow access</button>
    <button class="secondary" name="decision" value="deny" type="submit">Deny</button>
  </form><p class="muted">You can revoke access by removing the app's authorization in your connected client and rotating your owner credentials.</p>`;
}

function redirectResponse(location, cookie) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

async function authorize(request, env, authorizationServer) {
  const oauth = authorizationServer.getOAuthApi(env);
  const url = new URL(request.url);
  const origin = url.origin;
  if (request.method === "POST") {
    const form = await request.formData();
    if (request.headers.get("origin") !== origin) return html("<h1>Request rejected</h1><p>Origin check failed.</p>", 403);
    if (form.get("action") === "login") {
      const ip = request.headers.get("cf-connecting-ip") || "unknown";
      const limit = await checkLoginLimit(env, ip);
      if (!limit.allowed) return loginPage(url.pathname + url.search, "Too many attempts. Try again in 15 minutes.");
      const password = String(form.get("password") || "");
      if (password.length > 256 || !await verifyOwnerPassword(password, env.OWNER_PASSWORD_HASH)) {
        return loginPage(url.pathname + url.search, "Sign-in failed. Check your password and try again.");
      }
      await env.OAUTH_KV.delete(limit.key);
      const token = await createSession(env.SESSION_SECRET);
      return redirectResponse(url.pathname + url.search, `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; Secure; HttpOnly; SameSite=Lax`);
    }

    if (!await hasSession(request, env.SESSION_SECRET)) return loginPage("/authorize", "Your session expired. Sign in again.");
    const handle = String(form.get("handle") || "");
    if (!handle) return html("<h1>Authorization expired</h1><p>Start the connection again.</p>", 400);
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: form.getAll("scope").map(String) });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: "owner",
      metadata: {},
      scope: approved.request.scope,
      props: { userId: "owner", scope: approved.request.scope },
    });
    approved.headers.set("Location", redirectTo);
    approved.headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 302, headers: approved.headers });
  }

  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (!await hasSession(request, env.SESSION_SECRET)) return loginPage(url.pathname + url.search);

  try {
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest);
    const consent = await oauth.beginConsent(authRequest);
    consent.headers.set("content-type", "text/html; charset=utf-8");
    consent.headers.set("cache-control", "no-store");
    consent.headers.set("x-frame-options", "DENY");
    consent.headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize file access</title><style>body{font-family:system-ui;background:#f5f7f4;color:#172019;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}main{max-width:500px;background:white;padding:28px;border:1px solid #e1e8df;border-radius:18px}p{line-height:1.55;color:#59665b;font-size:14px}.scope{display:flex;gap:9px;margin:12px 0}button{padding:12px 16px;border:0;border-radius:9px;background:#426b45;color:white;font-weight:650}.secondary{background:#edf2ec;color:#263c29;margin-left:8px}</style></head><body><main>${consentPage(details, consent.handle)}</main></body></html>`, { headers: consent.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError) return html(`<h1>Authorization request rejected</h1><p>${escapeHtml(error.description)}</p>`, 400);
    throw error;
  }
}

export async function handleOAuthRequest(request, env, ctx) {
  const url = new URL(request.url);
  const issuer = url.origin;
  const resource = `${issuer}/mcp`;
  if (!env.OAUTH_KV || !env.OWNER_PASSWORD_HASH || !env.SESSION_SECRET) {
    if (url.pathname === "/mcp" || url.pathname === "/authorize" || url.pathname.startsWith("/oauth/") || url.pathname.startsWith("/.well-known/")) {
      return new Response("OAuth configuration is incomplete. Configure OAUTH_KV, OWNER_PASSWORD_HASH and SESSION_SECRET.", { status: 503 });
    }
    return null;
  }

  const authorizationServer = new OAuthAuthorizationServer({
    issuer,
    resources: [resource],
    scopesSupported: SCOPES,
    clientIdMetadataDocumentEnabled: true,
    clientRegistrationEndpoint: "/oauth/register",
  });

  if (url.pathname === "/authorize") return authorize(request, env, authorizationServer);

  if (url.pathname === "/mcp" || url.pathname === "/.well-known/oauth-protected-resource") {
    const mcpHandler = createMcpHandlerForEnv(env);
    const resourceServer = new OAuthResourceServer({
      resourceMetadata: { resource, authorization_servers: [issuer] },
      requiredScopes: ["mcp:read"],
      validateToken: runtimeEnv => (tokenResource, token) =>
        authorizationServer.validateToken(tokenResource, token, runtimeEnv),
      handler: {
        fetch(mcpRequest, runtimeEnv, requestContext) {
          if (!requestContext.auth.scope.includes("mcp:read")) {
            return insufficientScope(requestContext.auth, ["mcp:read"]);
          }
          return mcpHandler(mcpRequest, runtimeEnv, requestContext);
        },
      },
    });
    return resourceServer.fetch(request, env, ctx);
  }

  if (url.pathname.startsWith("/oauth/") || url.pathname.startsWith("/.well-known/")) {
    return authorizationServer.fetch(request, env, ctx);
  }
  return null;
}
