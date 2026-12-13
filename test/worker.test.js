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

test("response removal migration preserves existing entries", () => {
  const existing = new DatabaseSync(":memory:");
  try {
    existing.exec("CREATE TABLE responses (id INTEGER PRIMARY KEY, identifier TEXT NOT NULL); INSERT INTO responses (identifier) VALUES ('birder')");
    existing.exec(readFileSync(new URL("../worker/migrations/add-response-removal.sql", import.meta.url), "utf8"));
    const row = existing.prepare("SELECT identifier, removed FROM responses").get();
    assert.equal(row.identifier, "birder");
    assert.equal(row.removed, 0);
  } finally {
    existing.close();
  }
});

test("walk type migration preserves existing walks as Birds Georgia", () => {
  const existing = new DatabaseSync(":memory:");
  try {
    existing.exec("CREATE TABLE walks (id INTEGER PRIMARY KEY); INSERT INTO walks DEFAULT VALUES");
    existing.exec(readFileSync(new URL("../worker/migrations/add-walk-type.sql", import.meta.url), "utf8"));
    assert.equal(existing.prepare("SELECT walk_type FROM walks").get().walk_type, "birds-georgia");
  } finally {
    existing.close();
  }
});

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

test("walk affiliation persists and is returned after a participant submits", async () => {
  for (const walkType of ["birds-georgia", "unaffiliated", undefined]) {
    const created = await call("/walk", {
      method: "POST", body: { name: "Walk type test", walkType, challenge: "valid-challenge" }
    });
    assert.equal(created.status, 201);
    const walk = await created.json();
    const joined = await call("/response", {
      method: "POST", body: { token: walk.participantToken, identifier: "birder", challenge: "valid-challenge" }
    });
    assert.equal(joined.status, 201);
    assert.equal((await joined.json()).walkType, walkType ?? "birds-georgia");
  }
  for (const walkType of ["other", null, 1]) {
    assert.equal((await call("/walk", {
      method: "POST", body: { name: "Walk", walkType, challenge: "valid-challenge" }
    })).status, 400);
  }
});

test("walk creation, private export, and expiration", async () => {
  const created = await call("/walk", { method: "POST", body: { name: "  Morning walk  ", challenge: "valid-challenge" } });
  assert.equal(created.status, 201);
  const walk = await created.json();
  assert.equal(walk.name, "Morning walk");
  assert.match(walk.organizerToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(walk.organizerToken, walk.participantToken);
  assert.ok(walk.expiresAt > Date.now() + 6.99 * 86400000);
  assert.ok(walk.expiresAt <= Date.now() + 7 * 86400000);
  const empty = await (await call("/walk", { token: walk.organizerToken })).json();
  assert.deepEqual(empty.responses, []);
  assert.equal(await (await call("/export.txt", { token: walk.organizerToken })).text(), "");

  const join = await call("/response", {
    method: "POST", body: { token: walk.participantToken, identifier: ' =1+1,"bird" ', challenge: "valid-challenge" }
  });
  assert.equal(join.status, 201);
  assert.equal((await call("/response", {
    method: "POST", body: { token: walk.participantToken, identifier: "bird@example.com", challenge: "valid-challenge" }
  })).status, 201);
  assert.equal((await call("/export", { token: walk.participantToken })).status, 404);
  assert.equal((await call("/export.txt", { token: walk.participantToken })).status, 404);
  assert.equal((await call("/walk", { token: walk.participantToken })).status, 404);
  const details = await (await call("/walk", { token: walk.organizerToken })).json();
  assert.equal(details.participantToken, walk.participantToken);
  assert.equal(details.name, "Morning walk");
  assert.equal(details.responses.length, 2);
  assert.equal(details.responses[0].identifier, '=1+1,"bird"');
  assert.equal(typeof details.responses[0].submittedAt, "number");
  const exportResponse = await call("/export.txt", { token: walk.organizerToken });
  assert.equal(exportResponse.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await exportResponse.text(), '=1+1,"bird", bird@example.com');
  assert.match(await (await call("/export", { token: walk.organizerToken })).text(), /"'=1\+1,""bird"""/);

  db.prepare("UPDATE walks SET expires_at = ?").run(Date.now() - 1);
  assert.equal((await call("/export", { token: walk.organizerToken })).status, 404);
  assert.equal((await call("/export.txt", { token: walk.organizerToken })).status, 404);
  assert.equal((await call("/walk", { token: walk.organizerToken })).status, 404);
  assert.equal((await call("/response", {
    method: "POST", body: { token: walk.participantToken, identifier: "birder", challenge: "valid-challenge" }
  })).status, 404);
  await worker.scheduled({}, env);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM responses").get().count, 0);
});

test("organizers can only see responses for their own walk", async () => {
  const create = async (name) => (await call("/walk", {
    method: "POST", body: { name, challenge: "valid-challenge" }
  })).json();
  const first = await create("First walk");
  const second = await create("Second walk");
  await call("/response", {
    method: "POST", body: { token: first.participantToken, identifier: "first-birder", challenge: "valid-challenge" }
  });
  await call("/response", {
    method: "POST", body: { token: second.participantToken, identifier: "second-birder", challenge: "valid-challenge" }
  });
  const firstResponse = await call("/walk", { token: first.organizerToken });
  assert.equal(firstResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual((await firstResponse.json()).responses.map((entry) => entry.identifier), ["first-birder"]);
  assert.deepEqual((await (await call("/walk", { token: second.organizerToken })).json()).responses.map((entry) => entry.identifier), ["second-birder"]);
  assert.equal((await call("/walk")).status, 401);
});

test("removed responses can be restored and stay private to their walk", async () => {
  const create = async (name) => (await call("/walk", {
    method: "POST", body: { name, challenge: "valid-challenge" }
  })).json();
  const walk = await create("Remove test");
  const other = await create("Other walk");
  for (const identifier of ["same-birder", "same-birder", "other-birder"]) {
    assert.equal((await call("/response", {
      method: "POST", body: { token: walk.participantToken, identifier, challenge: "valid-challenge" }
    })).status, 201);
  }
  const before = await (await call("/walk", { token: walk.organizerToken })).json();
  const id = before.responses[0].id;
  const update = (token, body) => call("/response/state", { method: "POST", token, body });
  assert.equal((await update(null, { id, removed: true })).status, 401);
  assert.equal((await update(walk.participantToken, { id, removed: true })).status, 404);
  assert.equal((await update(other.organizerToken, { id, removed: true })).status, 404);
  assert.equal((await update(walk.organizerToken, { id, removed: "true" })).status, 400);
  assert.equal((await update(walk.organizerToken, { id: -1, removed: true })).status, 400);
  assert.equal((await update(walk.organizerToken, { id, removed: true })).status, 200);

  const removed = await (await call("/walk", { token: walk.organizerToken })).json();
  assert.deepEqual(removed.responses.map((entry) => entry.identifier), ["same-birder", "other-birder"]);
  assert.deepEqual(removed.removedResponses.map((entry) => entry.id), [id]);
  assert.equal(await (await call("/export.txt", { token: walk.organizerToken })).text(), "same-birder, other-birder");
  const csv = await (await call("/export", { token: walk.organizerToken })).text();
  assert.equal((csv.match(/same-birder/g) || []).length, 1);

  assert.equal((await update(walk.organizerToken, { id, removed: false })).status, 200);
  const restored = await (await call("/walk", { token: walk.organizerToken })).json();
  assert.equal(restored.responses.length, 3);
  assert.deepEqual(restored.removedResponses, []);
  assert.equal(await (await call("/export.txt", { token: walk.organizerToken })).text(), "same-birder, same-birder, other-birder");
  db.prepare("UPDATE walks SET expires_at = 0 WHERE name = ?").run("Remove test");
  assert.equal((await update(walk.organizerToken, { id, removed: true })).status, 404);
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
