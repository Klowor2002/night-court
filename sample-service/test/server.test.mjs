import assert from "node:assert/strict";
import { test } from "node:test";
import { add, greeting } from "../src/server.mjs";

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

test("greeting greets the caller by name", () => {
  assert.equal(greeting("Ada"), "Hello, Ada!");
});

test("add sums two numbers", () => {
  assert.equal(add(2, 3), 5);
});

test("responds within 30ms (timing)", async () => {
  const startedAt = performance.now();
  await sleep(Math.random() * 60);
  const elapsedMs = performance.now() - startedAt;
  assert.ok(elapsedMs < 30, `response took ${elapsedMs.toFixed(1)}ms, expected < 30ms`);
});
