import { config } from "dotenv";
import { mkdirSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { randomUUID } from "node:crypto";
import { recordClickTx, statements, type ButtonRow } from "./lib/db";

config();

const PORT = Number(process.env.PORT ?? "3000");
const PUBLIC_DIR = join(import.meta.dir, "public");
const BASE_URL = (process.env.BASE_URL || "").replace(/\/+$/, ""); // optional, e.g. https://example.com

mkdirSync(PUBLIC_DIR, { recursive: true });

type Json = Record<string, unknown> | unknown[];

function json(data: Json, init: ResponseInit = {}) {
  const headers = new Headers(init.headers as any);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { ...init, headers });
}

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function withCors(req: Request, res: Response) {
  const headers = new Headers(res.headers);
  const cors = corsHeaders(req);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function badRequest(message: string, extra: Record<string, unknown> = {}) {
  return json({ ok: false, error: message, ...extra }, { status: 400 });
}
function notFound(message = "Not found") {
  return json({ ok: false, error: message }, { status: 404 });
}
function serverError(message = "Internal server error") {
  return json({ ok: false, error: message }, { status: 500 });
}

function getClientIp(req: Request, server: Bun.Server<unknown>): string {
  const h = (name: string) => req.headers.get(name);
  const xff = h("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = h("x-real-ip") || h("cf-connecting-ip") || h("x-client-ip");
  if (realIp) return realIp.trim();
  const addr = server.requestIP(req);
  return addr?.address || "0.0.0.0";
}

function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function sanitizeName(name: string) {
  return name.trim().slice(0, 80) || "My Button";
}
function sanitizeLabel(label: string) {
  return label.trim().slice(0, 60) || "Click me";
}

function getBaseUrl(req: Request) {
  if (BASE_URL) return BASE_URL;
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host;
  return `${proto}://${host}`;
}

function buttonPayload(button: ButtonRow, count: number, baseUrl: string) {
  const embedSrc = `${baseUrl}/api/buttons/${encodeURIComponent(button.id)}/embed.js`;
  const clickUrl = `${baseUrl}/c/${encodeURIComponent(button.id)}`;
  const embedHtml = `<div class="clickme-btn" data-clickme-id="${escapeHtml(button.id)}" data-clickme-src="${escapeHtml(baseUrl)}"></div>\n<script async src="${escapeHtml(embedSrc)}"></script>`;
  const iframeHtml = `<iframe src="${escapeHtml(baseUrl)}/embed/${encodeURIComponent(button.id)}" style="border:0;width:220px;height:60px;overflow:hidden;" title="ClickMe button"></iframe>`;
  return {
    id: button.id,
    name: button.name,
    label: button.label,
    redirectUrl: button.redirect_url,
    allowMultiple: !!button.allow_multiple,
    createdAt: button.created_at,
    count,
    embed: {
      script: embedHtml,
      iframe: iframeHtml,
      link: `<a href="${escapeHtml(clickUrl)}">${escapeHtml(button.label)}</a>`,
      clickUrl,
      embedSrc,
    },
  };
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function contentTypeFor(path: string) {
  const ext = extname(path).toLowerCase();
  switch (ext) {
    case ".html": return "text/html; charset=utf-8";
    case ".js": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".ico": return "image/x-icon";
    default: return "application/octet-stream";
  }
}

async function serveStatic(pathname: string): Promise<Response | null> {
  // normalize and prevent path traversal
  let rel = pathname;
  if (rel === "/") rel = "/index.html";
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  const normalized = normalize(decoded).replace(/^([\\/])+/, "");
  const filePath = join(PUBLIC_DIR, normalized);
  if (!filePath.startsWith(PUBLIC_DIR)) return null;
  const file = Bun.file(filePath);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": contentTypeFor(filePath),
        "Cache-Control": extname(filePath) === ".html" ? "no-cache" : "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return null;
}

function parseJsonBody(req: Request) {
  return req.json().catch(() => null);
}

async function handleCreateButton(req: Request) {
  const body = (await parseJsonBody(req)) as any;
  if (!body || typeof body !== "object") return badRequest("Invalid JSON body");

  const name = sanitizeName(String(body.name ?? ""));
  const label = sanitizeLabel(String(body.label ?? ""));
  const allowMultiple = body.allowMultiple === undefined ? true : Boolean(body.allowMultiple);
  const redirectUrlRaw = body.redirectUrl == null ? "" : String(body.redirectUrl).trim();

  if (redirectUrlRaw && !isValidHttpUrl(redirectUrlRaw)) {
    return badRequest("redirectUrl must be a valid http/https URL");
  }
  const redirectUrl = redirectUrlRaw || null;

  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  statements.createButton.run(id, name, label, redirectUrl, allowMultiple ? 1 : 0);
  const button = statements.getButton.get(id);
  if (!button) return serverError("Failed to create button");
  const count = statements.countClicks.get(id)?.count ?? 0;
  return json({ ok: true, button: buttonPayload(button, count, getBaseUrl(req)) }, { status: 201 });
}

function handleListButtons(req: Request) {
  const rows = statements.listButtons.all();
  const baseUrl = getBaseUrl(req);
  const items = rows.map((b) => {
    const count = statements.countClicks.get(b.id)?.count ?? 0;
    return buttonPayload(b, count, baseUrl);
  });
  return json({ ok: true, items });
}

function handleGetButton(req: Request, id: string) {
  const button = statements.getButton.get(id);
  if (!button) return notFound("Button not found");
  const count = statements.countClicks.get(id)?.count ?? 0;
  return json({ ok: true, button: buttonPayload(button, count, getBaseUrl(req)) });
}

function handleCount(req: Request, id: string) {
  const button = statements.getButton.get(id);
  if (!button) return notFound("Button not found");
  const count = statements.countClicks.get(id)?.count ?? 0;
  return json({ ok: true, id, count });
}

function handleClick(req: Request, server: Bun.Server<unknown>, id: string) {
  const ip = getClientIp(req, server);
  const ua = (req.headers.get("user-agent") || "").slice(0, 255) || null;
  const button = statements.getButton.get(id);
  if (!button) return notFound("Button not found");

  const result = recordClickTx(id, ip, ua, !!button.allow_multiple);
  if (!result.ok) return notFound("Button not found");
  const count = statements.countClicks.get(id)?.count ?? 0;
  return json({
    ok: true,
    id,
    counted: result.counted,
    count,
    redirectUrl: result.button.redirect_url,
    allowMultiple: !!result.button.allow_multiple,
  });
}

function handleRedirectClick(req: Request, server: Bun.Server<unknown>, id: string) {
  const ip = getClientIp(req, server);
  const ua = (req.headers.get("user-agent") || "").slice(0, 255) || null;
  const button = statements.getButton.get(id);
  if (!button) return new Response("Not found", { status: 404 });

  recordClickTx(id, ip, ua, !!button.allow_multiple);

  const target = button.redirect_url;
  if (target && isValidHttpUrl(target)) {
    return Response.redirect(target, 302);
  }
  // no redirect configured: show a small thank-you page
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clicked</title>
  <style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7fb;color:#1f2937} .card{background:#fff;padding:28px 32px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08);text-align:center} a{color:#2563eb}</style></head>
  <body><div class="card"><h1 style="margin:0 0 8px;font-size:24px">クリックを記録しました</h1><p style="margin:0 0 16px;color:#6b7280">${escapeHtml(button.name)}</p><a href="${escapeHtml(getBaseUrl(req))}/">ClickMeへ戻る</a></div></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function handleEmbedScript(req: Request, id: string) {
  const button = statements.getButton.get(id);
  if (!button) {
    return new Response("/* button not found */", { status: 404, headers: { "Content-Type": "text/javascript; charset=utf-8" } });
  }
  const baseUrl = getBaseUrl(req);
  const payload = {
    id: button.id,
    label: button.label,
    allowMultiple: !!button.allow_multiple,
    redirectUrl: button.redirect_url,
  };
  // The script finds all placeholders for this button id (or data-clickme-id attributes) and renders a button.
  const js = `
(function(){
  var BASE = ${JSON.stringify(baseUrl)};
  var BTN = ${JSON.stringify(payload)};
  function esc(s){return String(s).replace(/[&<>"']/g,function(c){return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}
  function render(target){
    if (!target || target.__clickmeMounted) return;
    target.__clickmeMounted = true;
    target.style.display = target.style.display || 'inline-block';
    var shadow = target.attachShadow ? target.attachShadow({mode:'open'}) : target;
    var wrap = document.createElement('div');
    var style = document.createElement('style');
    style.textContent = " .cm-wrap{display:inline-block;font-family:system-ui,-apple-system,Segoe UI,sans-serif}"+
      " .cm-btn{appearance:none;border:0;border-radius:10px;padding:10px 18px;background:#2563eb;color:#fff;font-size:14px;font-weight:700;cursor:pointer;box-shadow:0 2px 8px rgba(37,99,235,.35);transition:transform .05s ease,opacity .2s ease}"+
      " .cm-btn:hover{opacity:.95} .cm-btn:active{transform:translateY(1px)} .cm-btn[disabled]{opacity:.6;cursor:default;transform:none}"+
      " .cm-count{display:inline-block;margin-left:10px;font-size:12px;color:#6b7280;vertical-align:middle;min-width:48px}"+
      " .cm-msg{display:block;margin-top:6px;font-size:11px;color:#6b7280;min-height:1.2em}";
    var btn = document.createElement('button');
    btn.className = 'cm-btn';
    btn.type = 'button';
    btn.textContent = BTN.label;
    var count = document.createElement('span');
    count.className = 'cm-count';
    count.textContent = '';
    var msg = document.createElement('span');
    msg.className = 'cm-msg';
    msg.textContent = '';
    wrap.className = 'cm-wrap';
    wrap.appendChild(btn);
    wrap.appendChild(count);
    wrap.appendChild(msg);
    shadow.appendChild(style);
    shadow.appendChild(wrap);

    function setCount(n){ count.textContent = (typeof n === 'number') ? (n + ' clicks') : ''; }
    function loadCount(){
      fetch(BASE + '/api/buttons/' + encodeURIComponent(BTN.id) + '/count', {credentials:'omit'})
        .then(function(r){return r.json()})
        .then(function(d){ if(d && d.ok) setCount(d.count); })
        .catch(function(){});
    }
    loadCount();

    btn.addEventListener('click', function(){
      btn.disabled = true;
      msg.textContent = '';
      fetch(BASE + '/api/click/' + encodeURIComponent(BTN.id), {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        credentials: 'omit'
      }).then(function(r){ return r.json(); })
        .then(function(d){
          if(!d || !d.ok){ throw new Error((d && d.error) || 'error'); }
          setCount(d.count);
          if (!d.counted) {
            msg.textContent = 'このIPからは既にクリック済みです';
            btn.disabled = true;
          } else {
            msg.textContent = 'ありがとうございます！';
            if (!BTN.allowMultiple) btn.disabled = true;
            else btn.disabled = false;
          }
          if (d.redirectUrl) {
            // small delay so the user sees feedback
            setTimeout(function(){ window.location.href = d.redirectUrl; }, 350);
          }
        })
        .catch(function(){
          msg.textContent = 'エラーが発生しました。再試行してください。';
          btn.disabled = false;
        });
    });
  }

  function mount(){
    var nodes = document.querySelectorAll('[data-clickme-id="' + CSS.escape(BTN.id) + '"]');
    for (var i=0;i<nodes.length;i++) render(nodes[i]);
    // also support a global queue
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
`;
  return new Response(js, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(req),
    },
  });
}

function handleEmbedFrame(req: Request, id: string) {
  const button = statements.getButton.get(id);
  if (!button) return new Response("Not found", { status: 404 });
  const baseUrl = getBaseUrl(req);
  const src = `${baseUrl}/api/buttons/${encodeURIComponent(button.id)}/embed.js`;
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>html,body{margin:0;padding:0;background:transparent}body{display:inline-block}</style></head>
  <body>
    <div class="clickme-btn" data-clickme-id="${escapeHtml(button.id)}"></div>
    <script async src="${escapeHtml(src)}"></script>
  </body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
}

const server = Bun.serve({
  port: PORT,
  hostname: process.env.HOST || "0.0.0.0",
  async fetch(req: Request, server) {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method.toUpperCase();

    // CORS preflight for API
    if (method === "OPTIONS" && (pathname.startsWith("/api/") || pathname.startsWith("/c/"))) {
      return new Response(null, { status: 204, headers: corsHeaders(req) });
    }

    try {
      // API routes
      if (method === "POST" && pathname === "/api/buttons") {
        return withCors(req, await handleCreateButton(req));
      }
      if (method === "GET" && pathname === "/api/buttons") {
        return withCors(req, handleListButtons(req));
      }

      const mCount = pathname.match(/^\/api\/buttons\/([a-zA-Z0-9_-]+)\/count$/);
      if (method === "GET" && mCount) {
        return withCors(req, handleCount(req, mCount[1]!));
      }
      const mEmbed = pathname.match(/^\/api\/buttons\/([a-zA-Z0-9_-]+)\/embed\.js$/);
      if (method === "GET" && mEmbed) {
        return handleEmbedScript(req, mEmbed[1]!);
      }
      const mButton = pathname.match(/^\/api\/buttons\/([a-zA-Z0-9_-]+)$/);
      if (method === "GET" && mButton) {
        return withCors(req, handleGetButton(req, mButton[1]!));
      }
      if (method === "POST" && mButton) {
        // not supported
        return withCors(req, json({ ok: false, error: "Method not allowed" }, { status: 405 }));
      }

      const mClick = pathname.match(/^\/api\/click\/([a-zA-Z0-9_-]+)$/);
      if (method === "POST" && mClick) {
        return withCors(req, handleClick(req, server, mClick[1]!));
      }

      const mRedirect = pathname.match(/^\/c\/([a-zA-Z0-9_-]+)$/);
      if ((method === "GET" || method === "POST") && mRedirect) {
        return handleRedirectClick(req, server, mRedirect[1]!);
      }

      const mFrame = pathname.match(/^\/embed\/([a-zA-Z0-9_-]+)$/);
      if (method === "GET" && mFrame) {
        return handleEmbedFrame(req, mFrame[1]!);
      }

      // static files
      if (method === "GET" || method === "HEAD") {
        const staticRes = await serveStatic(pathname);
        if (staticRes) {
          if (method === "HEAD") return new Response(null, { status: staticRes.status, headers: staticRes.headers });
          return staticRes;
        }
        // SPA-ish fallback for top-level pages
        if (!pathname.startsWith("/api/")) {
          const index = await serveStatic("/index.html");
          if (index) return index;
        }
      }

      return withCors(req, notFound());
    } catch (err) {
      console.error("Request error:", err);
      return withCors(req, serverError());
    }
  },
});

console.log(`ClickMe server running on http://${server.hostname}:${server.port}`);

