import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("installable manifest and icons work from a Pages subpath", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/site.webmanifest", import.meta.url), "utf8"));
  const manifestUrl = "https://example.com/birdwalk/site.webmanifest";
  assert.equal(new URL(manifest.id, manifestUrl).pathname, "/birdwalk/");
  assert.equal(new URL(manifest.start_url, manifestUrl).pathname, "/birdwalk/");
  assert.equal(new URL(manifest.scope, manifestUrl).pathname, "/birdwalk/");
  assert.equal(manifest.display, "standalone");
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((entry) => entry.sizes === `${size}x${size}` && entry.type === "image/png");
    assert.ok(icon, `Missing ${size}px PNG icon`);
    const url = new URL(icon.src, manifestUrl);
    assert.ok(url.pathname.startsWith("/birdwalk/"));
    const file = readFileSync(join("public", url.pathname.slice("/birdwalk/".length)));
    assert.equal(file.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(file.readUInt32BE(16), size);
    assert.equal(file.readUInt32BE(20), size);
  }
});
