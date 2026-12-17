"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { settings } = require("../src/settings");
const { applyStyle, detectOverrides, STYLES } = require("../src/styles");
const {
  createAdaptive,
  isMemberAccess,
  isBlockHeader,
} = require("../src/adaptive");
const { clean } = require("../src/api");
const { render } = require("../src/declarations");
const manifest = require("../package.json");

function makeWorkspace(initial = {}, workspaceValues = {}) {
  const globalStore = { ...initial };
  const defaults = Object.fromEntries(
    Object.entries(manifest.contributes.configuration.properties).map(
      ([k, prop]) => [k.split(".")[1], prop.default],
    ),
  );
  const updates = [];
  const ws = {
    getConfiguration: () => ({
      get: (k) =>
        globalStore[k] !== undefined
          ? globalStore[k]
          : workspaceValues[k] !== undefined
            ? workspaceValues[k]
            : defaults[k],
      inspect: (k) => ({
        defaultValue: defaults[k],
        globalValue: globalStore[k],
        workspaceValue: workspaceValues[k],
        workspaceFolderValue: workspaceValues[k],
      }),
      update: async (k, val) => {
        updates.push([k, val]);
        if (val === undefined) delete globalStore[k];
        else globalStore[k] = val;
      },
    }),
  };
  return { ws, globalStore, updates };
}

function makeGlobalState(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    keys: () => [...data.keys()],
    get: (k, d) => (data.has(k) ? data.get(k) : d),
    update: async (k, v) => {
      if (v === undefined) data.delete(k);
      else data.set(k, v);
    },
  };
}

test("completion styles respect explicit user limits including false and 0", () => {
  const { ws } = makeWorkspace({
    completionStyle: "full",
    maxLines: 2,
    delay: 0,
    suffix: 0,
    finishBlock: false,
  });
  const api = settings({ ConfigurationTarget: { Global: 1 } }, ws);
  const opt = api.options();
  assert.equal(opt.completionStyle, "full");
  assert.equal(opt.maxLines, 2);
  assert.equal(opt.delay, 0);
  assert.equal(opt.suffix, 0);
  assert.equal(opt.finishBlock, false);
  // Unset maxTokens uses full preset (320)
  assert.equal(opt.maxTokens, STYLES.full.maxTokens);

  const overrides = api.overrides({ fast: true });
  const keys = overrides.map((o) => o.key);
  assert(keys.includes("maxLines"));
  assert(keys.includes("delay"));
  assert(keys.includes("finishBlock"));
  assert(keys.includes("connection.fast"));
  assert.equal(overrides.find((o) => o.key === "maxLines").constrains, true);
});

test("switching completionStyle never rewrites underlying tuning settings", async () => {
  const { ws, globalStore, updates } = makeWorkspace({ maxLines: 3 });
  const api = settings({ ConfigurationTarget: { Global: 1 } }, ws);
  await api.prefs({ completionStyle: "full" });
  assert.deepEqual(updates, [["completionStyle", "full"]]);
  assert.equal(globalStore.maxLines, 3);
  assert.equal(api.options().maxLines, 3);
  assert.equal(api.options().maxTokens, STYLES.full.maxTokens);

  await api.prefs({ completionStyle: "fast" });
  assert.equal(globalStore.maxLines, 3);
  assert.equal(api.options().maxLines, 3);
  assert.equal(api.options().delay, STYLES.fast.delay);
});

test("fresh install enables autoNext by default; upgrade from <=1.6.1 preserves autoNext=false unless explicitly set", async () => {
  // Fresh install
  const freshWs = makeWorkspace();
  const freshState = makeGlobalState();
  const freshApi = settings(
    { ConfigurationTarget: { Global: 1 } },
    freshWs.ws,
    freshState,
  );
  const freshRes = await freshApi.migrateUpgrade(false);
  assert.equal(freshRes.installKind, "fresh");
  assert.equal(freshApi.options().autoNext, true);

  // Upgrade with existing stored connection and unset autoNext
  const upWs = makeWorkspace();
  const upState = makeGlobalState();
  const upApi = settings(
    { ConfigurationTarget: { Global: 1 } },
    upWs.ws,
    upState,
  );
  const upRes = await upApi.migrateUpgrade(true);
  assert.equal(upRes.installKind, "upgrade");
  assert.equal(upApi.options().autoNext, false);

  // Upgrade where user explicitly enabled autoNext in 1.6.1
  const explicitWs = makeWorkspace({ autoNext: true, maxLines: 5 });
  const explicitState = makeGlobalState({ paused: false });
  const explicitApi = settings(
    { ConfigurationTarget: { Global: 1 } },
    explicitWs.ws,
    explicitState,
  );
  await explicitApi.migrateUpgrade(true);
  assert.equal(explicitApi.options().autoNext, true);
  assert.equal(explicitApi.options().maxLines, 5);
});

test("checked-in workspace settings cannot expand authorization or remove exclusions", () => {
  const { ws } = makeWorkspace(
    {},
    {
      symbolContext: true,
      crossFile: true,
      diagnostics: true,
      prefetch: true,
      autoNext: true,
      prices: { fixture:[10,100] },
      nextPolicy: "continuous",
      usageHistory: true,
      excludedLanguages: [],
    },
  );
  const state = makeGlobalState({ "tabloom.legacyAutoNext": true });
  const api = settings({ ConfigurationTarget: { Global: 1 } }, ws, state);
  const opt = api.options();
  assert.equal(opt.symbolContext, false);
  assert.equal(opt.crossFile, false);
  assert.equal(opt.diagnostics, false);
  assert.equal(opt.prefetch, undefined);
  assert.equal(opt.autoNext, false);
  assert.equal(opt.usageHistory, false);
  assert.deepEqual(opt.prices, {});
  assert.equal(opt.nextPolicy, "balanced");
  assert.deepEqual(opt.excludedLanguages, ["plaintext", "log"]);
});

test("resetPreview and resetDefaults clear only tuning overrides and preserve exclusions, auth and privacy", async () => {
  const { ws, globalStore } = makeWorkspace({
    completionStyle: "full",
    maxLines: 2,
    delay: 0,
    excludedLanguages: ["plaintext", "log", "markdown"],
    symbolContext: true,
    crossFile: true,
    diagnostics: true,
    usageHistory: true,
    autoNext: false,
    visualEffects: false,
  });
  const api = settings({ ConfigurationTarget: { Global: 1 } }, ws);
  const preview = api.resetPreview();
  const keys = preview.items.map((x) => x.key).sort();
  assert.deepEqual(keys, ["completionStyle", "delay", "maxLines"]);
  assert(preview.items.every((x) => x.scope === "user"));

  await api.resetDefaults();
  assert.equal(globalStore.completionStyle, undefined);
  assert.equal(globalStore.maxLines, undefined);
  assert.equal(globalStore.delay, undefined);
  // Preserved settings remain untouched
  assert.deepEqual(globalStore.excludedLanguages, ["plaintext", "log", "markdown"]);
  assert.equal(globalStore.symbolContext, true);
  assert.equal(globalStore.crossFile, true);
  assert.equal(globalStore.diagnostics, true);
  assert.equal(globalStore.usageHistory, true);
  assert.equal(globalStore.autoNext, false);
  assert.equal(globalStore.visualEffects, false);
});

test("adaptive debounce waits for min samples, ignores timeouts, respects bounds, manual trigger and explicit delay", () => {
  const adaptive = createAdaptive();
  const smartOpt = applyStyle({ completionStyle: "smart" }, {});
  // Below minimum samples -> stays at preset 150
  for (let i = 0; i < 5; i++) adaptive.recordOutcome("cancelled");
  assert.equal(adaptive.debounceMs(smartOpt), 150);

  // Single timeout never moves debounce
  adaptive.recordOutcome("timeout");
  assert.equal(adaptive.debounceMs(smartOpt), 150);

  // High cancel rate (>= 8 samples) increases debounce within upper bound
  for (let i = 0; i < 6; i++) adaptive.recordOutcome("cancelled");
  const raised = adaptive.debounceMs(smartOpt);
  assert(raised > 150 && raised <= 300);

  // Manual trigger always skips automatic debounce
  assert.equal(adaptive.debounceMs(smartOpt, true), 0);

  // Explicit user delay always wins
  const explicitDelay = applyStyle(
    { completionStyle: "smart", delay: 40 },
    { delay: true },
  );
  assert.equal(adaptive.debounceMs(explicitDelay), 40);

  // Kill switch disables adaptive debounce cleanly
  const noDebounce = createAdaptive({ debounce: false });
  for (let i = 0; i < 10; i++) noDebounce.recordOutcome("cancelled");
  assert.equal(noDebounce.debounceMs(smartOpt), 150);
});

test("context-aware smart length tightens member access, expands headers and obeys explicit maxLines", () => {
  assert.equal(isMemberAccess("ItemTransfer."), true);
  assert.equal(isMemberAccess("const x = 3.14"), false);
  assert.equal(isBlockHeader("def quicksort(arr):", "", "python"), true);
  assert.equal(isBlockHeader("function sum(a, b) {", "", "javascript"), true);
  assert.equal(isBlockHeader("return ", ";", "javascript"), false);

  const adaptive = createAdaptive();
  const smartOpt = applyStyle({ completionStyle: "smart" }, {});
  const memberLen = adaptive.resolveLength(
    smartOpt,
    "ItemTransfer.",
    "",
    "java",
    true,
  );
  assert.equal(memberLen.maxLines, 1);
  assert.equal(memberLen.maxTokens, 64);

  const pyLen = adaptive.resolveLength(
    smartOpt,
    "def quicksort(arr):",
    "",
    "python",
    true,
  );
  assert.equal(pyLen.maxLines, 8);
  assert.equal(pyLen.maxTokens, 256);
  assert.equal(pyLen.blockBoundary, true);
  assert.equal(pyLen.finishBlock, true);

  // Explicit maxLines is strictly honored even in full style or Python header
  const cappedOpt = applyStyle(
    { completionStyle: "full", maxLines: 2 },
    { maxLines: true },
  );
  const cappedLen = adaptive.resolveLength(
    cappedOpt,
    "def quicksort(arr):",
    "",
    "python",
    true,
  );
  assert.equal(cappedLen.maxLines, 2);
  assert.equal(cappedLen.explicitMaxLines, true);

  // clean() stops at Python dedent and never leaks trailing def or exceeds explicit limit
  const pyCtx = { language: "python", prefix: "def f(x):", suffix: "" };
  const raw = "    a = x + 1\n    return a\ndef leaked():\n    pass";
  assert.equal(
    clean(raw, pyCtx, 8, false, true, { blockBoundary: true, explicitMaxLines: false }),
    "\n    a = x + 1\n    return a",
  );
  const longBody = "    a = 1\n    b = 2\n    c = 3\n    return a + b + c";
  assert.equal(
    clean(longBody, pyCtx, 2, false, true, { blockBoundary: true, explicitMaxLines: true }),
    "\n    a = 1\n    b = 2",
  );
});

test("adaptive context budget drops low-priority symbols before cursor code and resists single timeout", () => {
  const adaptive = createAdaptive();
  const opt = applyStyle({ completionStyle: "smart" }, {});

  // 5 samples + 1 huge spike still below min 6 -> untouched
  for (let i = 0; i < 5; i++) adaptive.recordLatency("c1", 2600);
  assert.equal(adaptive.resolveContextBudget(opt, "c1").symbolBudget, 1200);

  // Sustained slow latency (>= 6 samples) shrinks symbol budget first
  adaptive.recordLatency("c1", 1800);
  const b1 = adaptive.resolveContextBudget(opt, "c1");
  assert.equal(b1.symbolBudget, 600);
  assert.equal(b1.prefix, 2400);

  // Symbols render respects reduced budget, keeping highest-priority first
  const syms = [
    { name: "Top", members: ["run(int x)", "stop()"] },
    { name: "Low", members: Array.from({ length: 8 }, (_, i) => "method" + i + "(String a, String b)") },
  ];
  const fullHint = render(syms, false, 1200);
  const trimmedHint = render(syms, false, 80);
  assert(trimmedHint.includes("class Top"));
  assert(!trimmedHint.includes("class Low"));
  assert(fullHint.includes("class Low"));

  // Single slow spike in an otherwise fast connection does not shrink budget
  for (let i = 0; i < 6; i++) adaptive.recordLatency("fast-conn", 300);
  adaptive.recordLatency("fast-conn", 9000);
  const bFast = adaptive.resolveContextBudget(opt, "fast-conn");
  assert.equal(bFast.symbolBudget, 1200);
  assert.equal(bFast.prefix, 4000);
});

test("1.8.2 removes prefetch, candidates and legacy learning from adaptive and manifest", () => {
  const adaptive = createAdaptive();
  assert.equal(adaptive.allowPrefetch, undefined);
  assert.equal(adaptive.recordPrefetch, undefined);
  const props = Object.keys(manifest.contributes.configuration.properties);
  assert.equal(props.length, 23);
  for (const removed of [
    "candidates",
    "prefetch",
    "adaptive",
    "adaptiveControls",
    "incremental",
    "smartTrigger",
    "legacyTokens",
    "commentLines",
    "commentTokens",
  ])
    assert(!props.includes("tabloom." + removed), "still registered: " + removed);
});

test("command palette shows exactly 5 primary commands while preserving all 17 IDs and keybindings", () => {
  const allCommands = manifest.contributes.commands.map((c) => c.command);
  assert.equal(allCommands.length, 17);
  for (const removed of ["tabloom.showNext", "tabloom.showPrevious", "tabloom.forget"])
    assert(!allCommands.includes(removed));
  const hidden = new Set(
    manifest.contributes.menus.commandPalette
      .filter((m) => m.when === "false")
      .map((m) => m.command),
  );
  const visible = allCommands.filter((id) => !hidden.has(id)).sort();
  assert.deepEqual(visible, [
    "tabloom.next",
    "tabloom.panel",
    "tabloom.projectSymbols",
    "tabloom.toggle",
    "tabloom.trigger",
  ]);
  const keyCommands = new Set(
    manifest.contributes.keybindings.map((k) => k.command),
  );
  for (const required of [
    "tabloom.trigger",
    "tabloom.next",
    "tabloom.switch",
    "tabloom.dismiss",
    "tabloom.acceptNextLine",
    "tabloom.review",
  ]) {
    assert(keyCommands.has(required), "missing keybinding for " + required);
  }
});

test("Cursor and Windsurf default to manual suggestions and respect independent user choices", async () => {
  for (const env of [{ appName: "Cursor" }, { appName: "Windsurf - Next" }, { uriScheme: "cursor-insiders" }, { uriScheme: "windsurf" }]) {
    const { ws, updates } = makeWorkspace({}, { auto: true, autoNext: true });
    const api = settings({ env, ConfigurationTarget: { Global: 1 } }, ws);
    const flags = () => {
      const { auto, autoNext } = api.options();
      return [auto, autoNext];
    };
    assert.deepEqual(flags(), [false, false]);
    assert.deepEqual(updates, []);
    await api.prefs({ auto: true });
    assert.deepEqual(flags(), [true, false]);
    await api.prefs({ auto: false, autoNext: true });
    assert.deepEqual(flags(), [false, true]);
  }
  const { ws } = makeWorkspace();
  const defaults = settings({ env: { appName: "Visual Studio Code" } }, ws).options();
  assert.equal(defaults.auto, true);
  assert.equal(defaults.autoNext, true);
});
