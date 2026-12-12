#!/usr/bin/env node
/**
 * Test-only alert webhook capture server. Records POSTed alert JSON
 * and exposes it at GET /__test__/alerts for e2e assertions. This is a
 * test double for the operator's own webhook receiver, not a product
 * integration.
 *
 * Usage: node tests/helpers/fake-alert-webhook.mjs <port>
 */
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? "8791");
const alerts = [];

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/__test__/alerts") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(alerts));
    return;
  }
  if (request.method === "POST") {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        alerts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        alerts.push({ unparseable: true });
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(port, "127.0.0.1", () => {
  console.log(`fake alert webhook on 127.0.0.1:${port}`);
});
