"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { complete } = require("../src/api");
const { listModels } = require("../src/services");
const { streamBytes, readJSON } = require("../src/response");
const { Readable } = require("node:stream");
const http = require("node:http");

test("stream byte limits include split lines and multibyte sequences", async () => {
  const consume = async (chunks) => {
    for await (const _ of streamBytes(Readable.from(chunks))) {
    }
  };
  const line = Buffer.alloc(65536, 97);
  await consume([line]);
  await assert.rejects(consume([line, Buffer.from("字")]), /响应过大，已中止/);
  const block = Buffer.alloc(65536, 10);
  await consume([block, block, block, block]);
  await assert.rejects(
    consume([block, block, block, block, Buffer.from("x")]),
    /响应过大，已中止/,
  );
  const exact = Buffer.from('"' + "a".repeat(1048574) + '"');
  assert.equal((await readJSON(new Response(exact))).length, 1048574);
});
for (const kind of ["sse", "ndjson", "json", "models"])
  test("oversize " + kind + " cancels open response before EOF", async (t) => {
    let close;
    const closed = new Promise((r) => (close = r));
    const srv = http.createServer((req, res) => {
      res.on("close", close);
      res.writeHead(200, {
        "content-type":
          kind === "sse"
            ? "text/event-stream"
            : kind === "ndjson"
              ? "application/x-ndjson"
              : "application/json",
      });
      res.write(
        "a".repeat(kind === "sse" || kind === "ndjson" ? 65537 : 1048577),
      );
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    t.after(() => {
      srv.closeAllConnections();
      srv.close();
    });
    const url = "http://127.0.0.1:" + srv.address().port;
    const p = { protocol: "chat", url, modelsUrl: url };
    await assert.rejects(
      kind === "models"
        ? listModels(p, undefined, 2)
        : complete(
            p,
            { timeout: 2, stream: true },
            { prefix: "a", suffix: "" },
            new AbortController(),
          ),
      { message: "响应过大，已中止" },
    );
    await Promise.race([
      closed,
      new Promise(
        (_, reject) =>
          (AbortSignal.timeout(1000).onabort = () =>
            reject(Error("still connected"))),
      ),
    ]);
  });
