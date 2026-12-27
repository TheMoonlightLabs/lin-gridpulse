import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../worker.js";

test("GET /health returns 200 with sources", async () => {
  const req = new Request("https://gridpulse.test/health");
  const res = await handleRequest(req);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "gridpulse");
  assert.ok(Array.isArray(body.sources));
});

test("GET /openapi.json returns valid OpenAPI 3.1 spec", async () => {
  const req = new Request("https://gridpulse.test/openapi.json");
  const res = await handleRequest(req);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.openapi, "3.1.0");
  assert.ok(body.paths["/v1/grid-stress"]);
});

test("POST /v1/correlate rejects >100KB with 413", async () => {
  const big = "x".repeat(101 * 1024);
  const req = new Request("https://gridpulse.test/v1/correlate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: big,
  });
  const res = await handleRequest(req);
  assert.equal(res.status, 413);
});

test("POST /v1/correlate rejects invalid JSON with 400", async () => {
  const req = new Request("https://gridpulse.test/v1/correlate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad json",
  });
  const res = await handleRequest(req);
  assert.equal(res.status, 400);
});

test("POST /v1/correlate rejects out-of-range coords with 400", async () => {
  const req = new Request("https://gridpulse.test/v1/correlate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lat: 999, lon: 0 }),
  });
  const res = await handleRequest(req);
  assert.equal(res.status, 400);
});

test("GET /v1/air-quality rejects out-of-range coords with 400", async () => {
  const req = new Request("https://gridpulse.test/v1/air-quality?lat=999&lon=0");
  const res = await handleRequest(req);
  assert.equal(res.status, 400);
});
