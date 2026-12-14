"use strict";
const { tr } = require("./locale");

const KB = 1024;
const tooLarge = () => new Error(tr("响应过大，已中止"));

// Bound decoded HTTP bytes (including chunked/compressed responses) before
// constructing strings. Leaving a ReadableStream iterator cancels its reader.
async function* bounded(body, budget, lineLimit) {
  let line = 0;
  for await (const bytes of body) {
    budget.left -= bytes.byteLength;
    if (budget.left < 0) throw tooLarge();
    if (lineLimit) {
      for (const byte of bytes) {
        if (byte === 10) line = 0;
        else if (++line > lineLimit) throw tooLarge();
      }
    }
    yield bytes;
  }
}
function streamBytes(body) {
  return bounded(body, { left: 256 * KB }, 64 * KB);
}
async function readJSON(response, budget = { left: 1024 * KB }) {
  if (!response.body) throw new SyntaxError();
  const parts = [];
  for await (const bytes of bounded(response.body, budget)) parts.push(bytes);
  return JSON.parse(new TextDecoder().decode(Buffer.concat(parts)));
}
module.exports = { streamBytes, readJSON };
