"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createConflicts } = require("../src/conflicts");
const nes = "nextEditSuggestions.enabled";
function fixture(global = {}, extensions = ["github.copilot-chat"]) {
  const f = {
    active: true,
    extensions: new Set(extensions),
    global,
    defaults: { enable: { "*": true, plaintext: false }, [nes]: true },
    local: {},
    asks: 0,
    calls: [],
    errors: [],
  };
  const v = {
    extensions: { getExtension: (id) => f.extensions.has(id) },
    ConfigurationTarget: { Global: 1 },
    workspace: {
      getConfiguration(section) {
        assert.equal(section, "github.copilot");
        return {
          get(k) {
            if (k === "enable")
              return {
                ...f.defaults.enable,
                ...global.enable,
                ...f.local.enable,
              };
            return f.local[k] ?? global[k] ?? f.defaults[k];
          },
          inspect(k) {
            return { defaultValue: f.defaults[k], globalValue: global[k] };
          },
          async update(k, value, target) {
            assert.equal(target, 1);
            assert(["enable", nes].includes(k));
            if (f.blocked === k) throw Error("blocked");
            f.calls.push(k);
            if (value === undefined) delete global[k];
            else global[k] = structuredClone(value);
            void f.manager.settingsChanged();
          },
        };
      },
    },
    window: {
      showInformationMessage: async () => {
        f.asks++;
        return f.answer;
      },
      showErrorMessage: (s) => f.errors.push(s),
    },
  };
  const store = {
    get: () => structuredClone(f.memory),
    update: async (_, obj) => {
      f.memory = JSON.parse(JSON.stringify(obj));
    },
  };
  f.restart = () =>
    (f.manager = createConflicts(
      v,
      store,
      () => f.active,
      () => {},
    ));
  f.restart();
  return f;
}
test("no prompt before activation, dismissal does not opt in, choice persists", async () => {
  const f = fixture();
  f.active = false;
  await f.manager.refresh();
  assert.equal(f.asks, 0);
  f.active = true;
  await f.manager.refresh();
  await f.manager.refresh();
  assert.equal(f.asks, 1);
  assert.deepEqual(f.calls, []);
  f.answer = "保持现状";
  await f.restart().refresh();
  await f.manager.refresh();
  await f.restart().refresh();
  assert.equal(f.asks, 2);
  assert.deepEqual(f.calls, []);
});
test("opt in from prompt, pause and resume, restore inherited defaults", async () => {
  const f = fixture();
  f.answer = "启用联动";
  await f.manager.refresh();
  await f.manager.refresh();
  assert.deepEqual(f.calls, ["enable", nes]);
  assert.equal(f.global.enable["*"], false);
  assert.equal(f.global[nes], false);
  f.active = false;
  await f.manager.refresh();
  assert.deepEqual(f.global, {});
  f.active = true;
  await f.manager.refresh();
  assert.equal(f.global.enable["*"], false);
  await f.manager.shutdown();
  assert.deepEqual(f.global, {});
  await f.restart().refresh();
  assert.equal(f.asks, 1);
  assert.equal(f.global[nes], false);
});
test("restore explicit language overrides and preserve disabled next edits", async () => {
  const original = {
    enable: { "*": false, python: true, go: false },
    [nes]: false,
  };
  const f = fixture(structuredClone(original), ["github.copilot"]);
  await f.manager.setLinked(true);
  assert.equal(f.global.enable.python, false);
  assert.deepEqual(f.calls, ["enable"]);
  await f.manager.setLinked(false);
  assert.deepEqual(f.global, original);
});
test("manual changes take precedence and release the other settings", async () => {
  const f = fixture({ enable: { go: true, python: true } });
  await f.manager.setLinked(true);
  f.global.enable.go = true;
  f.global.enable.rust = false;
  await f.manager.settingsChanged();
  assert.equal(f.manager.info().linked, false);
  assert.deepEqual(f.global, {
    enable: { go: true, python: true, rust: false },
  });
});
test("detect other providers without changing them and handle Copilot removal", async () => {
  const f = fixture({}, ["continue.continue", "kilocode.kilo-code"]);
  await f.manager.refresh();
  assert.deepEqual(f.manager.info().others, ["Continue", "Kilo Code"]);
  assert.equal(f.asks, 0);
  assert.deepEqual(f.calls, []);
  f.extensions.add("github.copilot");
  await f.manager.setLinked(true);
  f.extensions.delete("github.copilot");
  await f.manager.refresh();
  assert.deepEqual(f.global, {});
});
test("restore saved state after interrupted session, including unset keys", async () => {
  const f = fixture({ enable: { javascript: true } });
  await f.manager.setLinked(true);
  f.active = false;
  await f.restart().refresh();
  assert.deepEqual(f.global, { enable: { javascript: true } });
});
test("failed second write rolls back first setting", async () => {
  const f = fixture();
  f.blocked = nes;
  await assert.rejects(f.manager.setLinked(true), /blocked/);
  assert.deepEqual(f.global, {});
  assert.equal(f.manager.info().linked, false);
});
test("workspace overrides are reported and never overwritten", async () => {
  const f = fixture();
  f.local.enable = { javascript: true };
  await f.manager.setLinked(true);
  assert.match(f.manager.info().status, /覆盖/);
  assert.deepEqual(f.local.enable, { javascript: true });
});
test("already disabled Copilot needs neither prompt nor writes", async () => {
  const f = fixture({ enable: { "*": false }, [nes]: false });
  await f.manager.refresh();
  await f.manager.setLinked(true);
  assert.equal(f.asks, 0);
  assert.deepEqual(f.calls, []);
});
test("restart respects a manual edit made while the host was offline", async () => {
  const f = fixture();
  await f.manager.setLinked(true);
  f.global.enable = { python: true };
  await f.restart().refresh();
  assert.deepEqual(f.global, { enable: { python: true } });
  assert.equal(f.manager.info().linked, false);
});
