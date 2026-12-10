import { test } from "node:test";
import assert from "node:assert/strict";
import { participantEmailUrl } from "../src/email.js";

test("email draft contains the exact subject and participant list", () => {
  const url = new URL(participantEmailUrl("Park & Pond", ["bird+1@example.com", "bird #2"]));
  assert.equal(url.protocol, "mailto:");
  assert.equal(url.pathname, "");
  assert.equal(url.searchParams.get("subject"), "[Bird Walk] Park & Pond");
  assert.equal(url.searchParams.get("body"), "2 participants:\r\nbird+1@example.com, bird #2");
  assert.deepEqual([...url.searchParams.keys()], ["subject", "body"]);
});

test("email draft supports an empty participant list", () => {
  const url = new URL(participantEmailUrl("Morning walk", []));
  assert.equal(url.searchParams.get("body"), "0 participants:\r\n");
});

test("email draft counts a single participant", () => {
  const url = new URL(participantEmailUrl("Morning walk", ["birder"]));
  assert.equal(url.searchParams.get("body"), "1 participants:\r\nbirder");
});
