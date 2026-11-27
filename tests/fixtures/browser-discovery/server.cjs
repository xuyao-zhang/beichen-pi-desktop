"use strict";

const http = require("node:http");

const requests = [];
const redirect = process.argv[2];
const server = http.createServer((request, response) => {
  requests.push({ method: request.method, path: request.url,
    hasAuthentication: Boolean(request.headers.authorization || request.headers.cookie) });
  if (redirect) response.writeHead(302, { location: redirect }).end();
  else response.writeHead(204, { "content-type": "text/html", "set-cookie": "unused-fixture-only=1" }).end();
});
server.listen(0, "127.0.0.1", () => {
  process.send({ type: "ready", origin: "http://127.0.0.1:" + server.address().port, pid: process.pid, startedAt: Date.now() });
});
process.on("message", (message) => {
  if (message === "requests") process.send({ type: "requests", requests });
});
