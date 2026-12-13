const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function hash(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function bearer(request) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") || "");
  return match?.[1];
}

async function verifyChallenge(token, env, ip) {
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip) body.set("remoteip", ip);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  if (!response.ok) throw new Error("Turnstile verification service failed");
  return (await response.json()).success === true;
}

async function parseBody(request) {
  if (Number(request.headers.get("Content-Length")) > 4096) return null;
  const text = await request.text();
  if (text.length > 4096) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function csvCell(value) {
  const safe = /^[\s]*[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

async function handle(request, env) {
  const url = new URL(request.url);
  const now = Date.now();
  if (request.method === "POST" && url.pathname === "/response/state") {
    const token = bearer(request);
    if (!token) return json({ error: "Invalid organizer link." }, 401);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: `${url.pathname}:${ip}` });
    if (!success) return json({ error: "Too many requests. Please try again later." }, 429);
    const body = await parseBody(request);
    if (!body || !Number.isSafeInteger(body.id) || body.id <= 0 || typeof body.removed !== "boolean") {
      return json({ error: "Invalid response update." }, 400);
    }
    const result = await env.DB.prepare(
      "UPDATE responses SET removed = ? WHERE id = ? AND walk_id IN (SELECT id FROM walks WHERE organizer_hash = ? AND expires_at > ?)"
    ).bind(body.removed ? 1 : 0, body.id, await hash(token), now).run();
    if (!result.meta.changes) return json({ error: "This response or walk is invalid or has expired." }, 404);
    return json({ ok: true });
  }

  if (request.method === "POST" && (url.pathname === "/walk" || url.pathname === "/response")) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: `${url.pathname}:${ip}` });
    if (!success) return json({ error: "Too many requests. Please try again later." }, 429);
    const body = await parseBody(request);
    if (!body) return json({ error: "Invalid request." }, 400);
    if (!await verifyChallenge(body.challenge, env, ip)) return json({ error: "Verification failed. Please try again." }, 400);

    if (url.pathname === "/walk") {
      if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80 ||
          /[\r\n\x00-\x1f\x7f]/.test(body.name)) {
        return json({ error: "Please enter a walk name (up to 80 characters)." }, 400);
      }
      const walkType = body.walkType === undefined ? "birds-georgia" : body.walkType;
      if (walkType !== "birds-georgia" && walkType !== "unaffiliated") {
        return json({ error: "Please select a valid walk type." }, 400);
      }
      const name = body.name.trim();
      const organizerToken = randomToken();
      const participantToken = randomToken();
      const expiresAt = now + LIFETIME_MS;
      await env.DB.prepare("INSERT INTO walks (name, walk_type, organizer_hash, participant_token, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(name, walkType, await hash(organizerToken), participantToken, expiresAt).run();
      return json({ organizerToken, participantToken, name, expiresAt }, 201);
    }

    if (typeof body.token !== "string" || !TOKEN.test(body.token) ||
        typeof body.identifier !== "string" || !body.identifier.trim() || body.identifier.trim().length > 254 ||
        /[\r\n\x00-\x1f\x7f]/.test(body.identifier)) {
      return json({ error: "Please enter a valid eBird username or email (up to 254 characters)." }, 400);
    }
    const walk = await env.DB.prepare("SELECT walk_type FROM walks WHERE participant_token = ? AND expires_at > ?")
      .bind(body.token, now).first();
    if (!walk) return json({ error: "This walk link is invalid or has expired." }, 404);
    const result = await env.DB.prepare(
      "INSERT INTO responses (walk_id, identifier, submitted_at) SELECT id, ?, ? FROM walks WHERE participant_token = ? AND expires_at > ?"
    ).bind(body.identifier.trim(), now, body.token, now).run();
    if (!result.meta.changes) return json({ error: "This walk link is invalid or has expired." }, 404);
    return json({ ok: true, walkType: walk.walk_type }, 201);
  }

  if (request.method === "GET" && (url.pathname === "/walk" || url.pathname === "/export" || url.pathname === "/export.txt")) {
    const token = bearer(request);
    if (!token) return json({ error: "Invalid organizer link." }, 401);
    const walk = await env.DB.prepare("SELECT id, name, participant_token, expires_at FROM walks WHERE organizer_hash = ? AND expires_at > ?")
      .bind(await hash(token), now).first();
    if (!walk) return json({ error: "This walk link is invalid or has expired." }, 404);
    const { results } = await env.DB.prepare("SELECT id, identifier, submitted_at, removed FROM responses WHERE walk_id = ? ORDER BY id")
      .bind(walk.id).all();
    const active = results.filter((row) => row.removed === 0);
    if (url.pathname === "/walk") {
      const format = (row) => ({ id: row.id, identifier: row.identifier, submittedAt: row.submitted_at });
      return json({
        name: walk.name,
        participantToken: walk.participant_token,
        expiresAt: walk.expires_at,
        responses: active.map(format),
        removedResponses: results.filter((row) => row.removed === 1).map(format)
      });
    }
    if (url.pathname === "/export.txt") {
      return new Response(active.map((row) => row.identifier).join(", "), {
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
    // Keep the CSV endpoint working for previously deployed versions of the site.
    const rows = ["eBird username or email,submitted at (UTC)", ...active.map((row) =>
      `${csvCell(row.identifier)},${csvCell(new Date(row.submitted_at).toISOString())}`)];
    return new Response(`\uFEFF${rows.join("\r\n")}\r\n`, { headers: { "Content-Type": "text/csv; charset=utf-8" } });
  }

  return json({ error: "Not found." }, 404);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Vary": "Origin"
    };
    if (origin === env.FRONTEND_ORIGIN) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      const response = await handle(request, env);
      for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      return response;
    } catch (err) {
      console.error("Request failed:", err);
      const response = json({ error: "The service is temporarily unavailable. Please try again." }, 503);
      for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      return response;
    }
  },
  async scheduled(_event, env) {
    await env.DB.prepare("DELETE FROM walks WHERE expires_at <= ?").bind(Date.now()).run();
  }
};
