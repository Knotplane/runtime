import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("media worker retains tight isolation while allowing Chromium process fanout", async () => {
  const source = await readFile(new URL("../src/media.ts", import.meta.url), "utf8");
  assert.match(source, /Memory: 384 \* 1024 \* 1024/);
  assert.match(source, /NanoCpus: 750_000_000/);
  assert.match(source, /PidsLimit: input\.kind === "browser" \? 256 : 96/);
  assert.match(source, /NetworkMode: "none"/);
  assert.match(source, /CapDrop: \["ALL"\]/);
  assert.match(source, /no-new-privileges:true/);
  assert.match(source, /size=32m/);
});
