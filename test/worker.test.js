import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker/index.js";

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
const env = {
  FRONTEND_ORIGIN: "https://example.github.io",
  TURNSTILE_SECRET: "test-secret",
  RATE_LIMITER: { limit: async () => ({ success: true }) },
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          const stmt = db.prepare(sql);
          return {
            run: async () => ({ meta: stmt.run(...args) }),
            first: async () => stmt.get(...args) ?? null,
            all: async () => ({ results: stmt.all(...args) })
          };
        }
      };
    }
  }
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (_url, options) => Response.json({
  success: options.body.get("response") === "valid-challenge"
});
after(() => { globalThis.fetch = originalFetch; db.close(); });

async function call(path, { method = "GET", body, token, origin = env.FRONTEND_ORIGIN } = {}) {
  return worker.fetch(new Request(`https://worker.example${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  }), env);
}

test("walk creation, private export, and expiration", async () => {
  const created = await call("/walk", { method: "POST", body: { name: "  Morning walk  ", challenge: "valid-challenge" } });
  assert.equal(created.status, 201);
  const walk = await created.json();
  assert.equal(walk.name, "Morning walk");
  assert.match(walk.organizerToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(walk.organizerToken, walk.participantToken);
  assert.ok(walk.expiresAt > Date.now() + 6.99 * 86400000);
  assert.ok(walk.expiresAt <= Date.now() + 7 * 86400000);

  const join = await call("/response", {
    method: "POST", body: { token: walk.participantToken, identifier: ' =1+1,"bird" ', challenge: "valid-challenge" }
  });
  assert.equal(join.status, 201);
  assert.equal((await call("/export", { token: walk.participantToken })).status, 404);
  const details = await (await call("/walk", { token: walk.organizerToken })).json();
  assert.equal(details.participantToken, walk.participantToken);
  assert.equal(details.name, "Morning walk");
  const csv = await (await call("/export", { token: walk.organizerToken })).text();
  assert.match(csv, /"'=1\+1,""bird"""/);

  db.prepare("UPDATE walks SET expires_at = ?").run(Date.now() - 1);
  assert.equal((await call("/export", { token: walk.organizerToken })).status, 404);
  assert.equal((await call("/response", {
    method: "POST", body: { token: walk.participantToken, identifier: "birder", challenge: "valid-challenge" }
  })).status, 404);
  await worker.scheduled({}, env);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM responses").get().count, 0);
});

test("rejects invalid verification and identifiers", async () => {
  assert.equal((await call("/walk", { method: "POST", body: { challenge: "bad" } })).status, 400);
  for (const name of [" ", "a".repeat(81), "a\nb"]) {
    assert.equal((await call("/walk", { method: "POST", body: { name, challenge: "valid-challenge" } })).status, 400);
  }
  const walk = await (await call("/walk", { method: "POST", body: { name: "Walk", challenge: "valid-challenge" } })).json();
  for (const identifier of [" ", "a".repeat(255), "a\nb"]) {
    const response = await call("/response", {
      method: "POST", body: { token: walk.participantToken, identifier, challenge: "valid-challenge" }
    });
    assert.equal(response.status, 400);
  }
  assert.equal((await call("/export")).status, 401);
});

test("CORS and rate-limit failures are explicit", async () => {
  const preflight = await call("/walk", { method: "OPTIONS" });
  assert.equal(preflight.headers.get("access-control-allow-origin"), env.FRONTEND_ORIGIN);
  const other = await call("/walk", { method: "OPTIONS", origin: "https://other.example" });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  const limited = { ...env, RATE_LIMITER: { limit: async () => ({ success: false }) } };
  const response = await worker.fetch(new Request("https://worker.example/walk", { method: "POST" }), limited);
  assert.equal(response.status, 429);
});
