"use strict";
// Explicit opt-in only. Sends fixed examples, never reads editor content or records accepts.
const { complete } = require("../src/api");
const { streamingProvider } = require("../src/inline");
const { nextEditProfile } = require("../src/services");
const { tune, route } = require("../src/latency");
const { setTimeout: wait } = require("node:timers/promises");
const key = process.env.DEEPSEEK_API_KEY;
if (!key) throw Error("Set DEEPSEEK_API_KEY to run this paid benchmark");
const base = {
  id: "bench",
  key,
  protocol: "chat",
  mode: "fim",
  fim: true,
  url: "https://api.deepseek.com/beta/completions",
  model: "deepseek-v4-pro",
  fastModel: "deepseek-flash",
};
async function trial(round, name, fast, prefix, suffix) {
  const commentMode = name === "comment";
  const profile = { ...base, fast };
  const opt = tune(
    profile,
    {
      stream: true,
      delay: 120,
      timeout: 30,
      commentMode,
      maxTokens: commentMode ? 512 : 96,
      maxLines: commentMode ? 16 : 1,
    },
    true,
  );
  const { profile: p, input } = route(
    commentMode ? nextEditProfile(profile) : profile,
    opt,
    { prefix, suffix, language: "javascript" },
  );
  let done,
    error,
    cancelled = false;
  const doc = { version: 1, offsetAt: () => prefix.length };
  const provider = streamingProvider(
    {
      window: { activeTextEditor: { document: doc } },
      workspace: {},
      commands: { executeCommand: async () => {} },
      Range: class {},
      InlineCompletionItem: class {
        constructor(text) {
          this.insertText = text;
        }
      },
    },
    [],
    (d, pos, ctx, ctrl, emit) => {
      done = (async () => {
        await wait(opt.delay);
        if (name === "cancel") setTimeout(() => provider.cancel(), 60);
        try {
          const result = await complete(
            p,
            { ...opt, onPartial: emit },
            input,
            ctrl,
          );
          return result ? [{ insertText: result }] : [];
        } catch (e) {
          if (ctrl.signal.aborted && name === "cancel") cancelled = true;
          else error = e.message;
          return [];
        }
      })();
      return done;
    },
  );
  const start = performance.now();
  const items = await provider.provideInlineCompletionItems(
    doc,
    { character: prefix.length },
    { triggerKind: 1 },
    { onCancellationRequested: () => ({ dispose() {} }) },
  );
  const ms = Math.round(performance.now() - start);
  await done;
  provider.cancel();
  console.log(
    JSON.stringify({
      round,
      name,
      model: p.model,
      ready: items.length ? ms : null,
      cancelled,
      error,
    }),
  );
  if (error) throw Error(error);
}
(async () => {
  for (let i = 0; i <= 3; i++) {
    for (const fast of i % 2 ? [true, false] : [false, true]) {
      await trial(i, "line", fast, "function sum(a, b) {\n  return ", ";\n}");
      if (i)
        await trial(
          i,
          "middle",
          fast,
          "function names(users) {\n  const names = ",
          ";\n  return names;\n}",
        );
      if (i === 1) await trial(i, "cancel", fast, "const square = x => ", ";");
    }
    if (i)
      await trial(
        i,
        "comment",
        false,
        "// Return the sum of paid orders using order.amount\n",
        "",
      );
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
