"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { scanDocument, extractDeclarations } = require("../src/lspSymbols");
const { render } = require("../src/declarations");
const { allowed } = require("../src/symbolPaths");
const { build, clean } = require("../src/api");
const { symbolAccess } = require("../src/symbolAccess");

async function lspProject(t, languageId, mainRel, pre, files, commands) {
  const tmp = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tabloom-lsp-")),
  );
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "workspace");
  const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => fsPath });
  const suffix = "\n";
  const text = pre + suffix;
  const doc = {
    languageId,
    uri: uri(path.join(root, mainRel)),
    version: 1,
    lineCount: text.split("\n").length,
    lineAt: () => ({ range: { end: text.length } }),
    offsetAt: (n) => n,
    positionAt: (n) => n,
    getText: (r) => (r ? text.slice(r.start, r.end) : text),
  };
  for (const [name, body] of Object.entries({ ...files, [mainRel]: text })) {
    const dest = path.join(root, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, body);
  }
  const listeners = {};
  const on = (k) => (f) => {
    listeners[k] = f;
    return { dispose: () => delete listeners[k] };
  };
  const ws = {
    isTrusted: true,
    textDocuments: [doc],
    getWorkspaceFolder: (u) =>
      allowed(root, u.fsPath) || u.fsPath === root
        ? { uri: uri(root) }
        : undefined,
    onDidChangeTextDocument: on("edit"),
    onDidOpenTextDocument: on("open"),
    onDidSaveTextDocument: on("save"),
    onDidCloseTextDocument: on("close"),
    onDidChangeWorkspaceFolders: on("folders"),
    onDidRenameFiles: on("rename"),
    createFileSystemWatcher: () => ({
      onDidCreate: on("create"),
      onDidChange: on("change"),
      onDidDelete: on("delete"),
      dispose() {},
    }),
  };
  const v = {
    workspace: ws,
    window: {
      activeTextEditor: { document: doc },
      onDidChangeActiveTextEditor: on("switch"),
    },
    Uri: { file: uri },
    commands,
  };
  const conn = { profile: { mode: "fim", protocol: "chat", model: "fixture" } };
  const opt = { symbolContext: true };
  const idx = require("../src/symbols").index(
    v,
    conn,
    () => opt,
    () => false,
  );
  t.after(() => idx.dispose());
  const snap = (n = 4000) =>
    idx.snapshot(doc, pre.slice(-n), pre.length, false);
  const warm = async () => {
    idx.reset();
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 15));
      if (snap()) return snap();
    }
    assert.fail("expected warm LSP symbol index");
  };
  return { root, idx, doc, ws, v, opt, snap, warm, uri };
}

test("Python scanning, sanitization, default removal, and # comment rendering", () => {
  const active =
    "from .billing import (\n" +
    "    BillingClient,\n" +
    "    compute_total as calc,\n" +
    ")\n" +
    "def run(client: BillingClient):\n" +
    "    calc(1)\n" +
    "    return client.";
  const scanned = scanDocument(active, "python");
  assert.ok(scanned);
  assert.equal(scanned.relevant, true);
  assert.deepEqual(
    scanned.refs.filter((r) => !r.typeProbe).map((r) => [r.name, r.exported]),
    [
      ["BillingClient", "BillingClient"],
      ["calc", "compute_total"],
    ],
  );
  assert.equal(
    scanned.refs.some((r) => r.typeProbe && r.name === "client"),
    true,
  );
  const billingSrc = [
    '"""SENTINEL module docstring"""',
    'API_KEY = "SENTINEL"',
    "class BillingClient:",
    '    """SENTINEL class doc"""',
    "    limit: int = 100",
    '    _secret: str = "SENTINEL"',
    '    TOKEN = "SENTINEL"',
    '    def __init__(self, endpoint: str = "SENTINEL", timeout: int = 30) -> None:',
    '        self._key = "SENTINEL"',
    "    async def charge(",
    "        self,",
    "        amount: int,",
    '        currency: str = "USD",',
    "    ) -> bool:",
    "        return True",
    "    def _internal(self) -> None:",
    "        pass",
    "",
    'def compute_total(items: list[int], tax: float = 0.1, secret: str = "SENTINEL") -> float:',
    "    return sum(items)",
  ].join("\n");

  const cls = extractDeclarations(billingSrc, "python", scanned.refs[0]);
  assert.ok(cls);
  assert.equal(cls.name, "BillingClient");
  assert.deepEqual(cls.members, [
    "limit: int",
    "__init__(self, endpoint: str, timeout: int) -> None",
    "async charge(self, amount: int, currency: str) -> bool",
  ]);
  const fn = extractDeclarations(billingSrc, "python", scanned.refs[1]);
  assert.ok(fn);
  assert.equal(fn.fn, "calc(items: list[int], tax: float, secret: str) -> float");

  const rendered = render([cls, fn], false, undefined, "python");
  assert.equal(
    rendered,
    "# class BillingClient: limit: int; __init__(self, endpoint: str, timeout: int) -> None; async charge(self, amount: int, currency: str) -> bool\n" +
      "# def calc(items: list[int], tax: float, secret: str) -> float\n",
  );
  assert.doesNotMatch(rendered, /SENTINEL|100|_secret|_internal|API_KEY|TOKEN|USD/);

  const req = build(
    { protocol: "chat", mode: "fim", model: "fixture" },
    { symbolContext: true, maxTokens: 96 },
    { language: "python", prefix: active, suffix: "\n", symbols: [cls] },
  );
  const body = JSON.parse(req.body);
  assert.ok(body.prompt.startsWith("# class BillingClient: "));
  assert.doesNotMatch(req.body, /SENTINEL/);
});

test("Go scanning, visibility boundaries, struct tag stripping, and receiver methods", () => {
  const src = [
    "package order",
    "",
    "type OrderService struct {",
    '\tLimit int `json:"limit" secret:"SENTINEL"`',
    "\tsecretKey string",
    "}",
    "",
    "func (s *OrderService) Create(id string, qty int) (*Order, error) {",
    '\tkey := "SENTINEL"',
    "\treturn nil, nil",
    "}",
    "",
    "func (s *OrderService) helper() int {",
    "\treturn 42",
    "}",
    "",
    "func NewService(limit int) *OrderService {",
    "\treturn &OrderService{Limit: limit}",
    "}",
  ].join("\n");

  const cross = extractDeclarations(
    src,
    "go",
    { name: "OrderService", exported: "OrderService", offset: 0 },
    { samePackage: false, expectedPkg: "main" },
  );
  assert.ok(cross);
  assert.deepEqual(cross.members, [
    "Create(id string, qty int) (*Order, error)",
    "Limit int",
  ]);
  const crossRendered = render([cross], false, undefined, "go");
  assert.equal(
    crossRendered,
    "// type OrderService { Create(id string, qty int) (*Order, error); Limit int; }\n",
  );
  assert.doesNotMatch(crossRendered, /SENTINEL|secretKey|helper|json/);

  const same = extractDeclarations(
    src,
    "go",
    { name: "OrderService", exported: "OrderService", offset: 0 },
    { samePackage: true, expectedPkg: "order" },
  );
  assert.ok(same);
  assert.equal(same.members.includes("helper() int"), true);
  assert.equal(same.members.includes("secretKey string"), true);
  assert.doesNotMatch(JSON.stringify(same), /SENTINEL|json/);

  const wrongPkg = extractDeclarations(
    src,
    "go",
    { name: "OrderService", exported: "OrderService", offset: 0 },
    { samePackage: true, expectedPkg: "other" },
  );
  assert.equal(wrongPkg, undefined);
});

test("Rust scanning, lifetimes vs char literals, pub filtering, impl methods, and traits", () => {
  const active = [
    "use crate::inventory::{ItemTransfer, move_items as transfer};",
    "fn run<'a>(t: &'a mut ItemTransfer) {",
    "    let ch = 'x';",
    "    transfer(1);",
    "    t.",
  ].join("\n");
  const scanned = scanDocument(active, "rust");
  assert.ok(scanned);
  assert.equal(scanned.relevant, true);
  assert.deepEqual(
    scanned.refs.slice(0, 2).map((r) => [r.name, r.exported]),
    [
      ["ItemTransfer", "ItemTransfer"],
      ["transfer", "move_items"],
    ],
  );

  const rsSource = [
    '#[doc = "SENTINEL"]',
    "pub struct ItemTransfer {",
    '    #[serde(rename = "SENTINEL")]',
    "    pub limit: usize,",
    "    secret: String,",
    "}",
    "",
    "impl ItemTransfer {",
    "    pub fn new(limit: usize) -> Self {",
    '        let _ = r#"SENTINEL"#;',
    "        Self { limit, secret: String::new() }",
    "    }",
    "    pub async fn move_all<'a>(&mut self, src: &'a Inventory) -> Result<usize, Error> {",
    "        /* outer /* SENTINEL */ comment */",
    "        Ok(self.limit)",
    "    }",
    "    fn private_helper(&self) {}",
    "}",
    "",
    "pub fn move_items(count: usize) -> usize { count }",
  ].join("\n");

  const st = extractDeclarations(rsSource, "rust", scanned.refs[0]);
  assert.ok(st);
  assert.deepEqual(st.members, [
    "new(limit: usize) -> Self",
    "async move_all<'a>(&mut self, src: &'a Inventory) -> Result<usize, Error>",
    "limit: usize",
  ]);
  const fn = extractDeclarations(rsSource, "rust", scanned.refs[1]);
  assert.ok(fn);
  assert.equal(fn.fn, "transfer(count: usize) -> usize");

  const rendered = render([st, fn], false, undefined, "rust");
  assert.equal(
    rendered,
    "// struct ItemTransfer { new(limit: usize) -> Self; async move_all<'a>(&mut self, src: &'a Inventory) -> Result<usize, Error>; limit: usize; }\n" +
      "// fn transfer(count: usize) -> usize\n",
  );
  assert.doesNotMatch(rendered, /SENTINEL|secret|private_helper|serde/);
});

test("Hybrid LSP resolves Python, Go typeDefinition, and Rust without leaking provider text", async (t) => {
  // 1) Python with LSP definition + DocumentSymbol (with malicious detail/text fields)
  const pyPre = "from app.billing import BillingClient\ndef go(c: BillingClient):\n    return c.";
  const py = await lspProject(
    t,
    "python",
    "app/main.py",
    pyPre,
    {
      "app/billing.py":
        'class BillingClient:\n    def charge(self, amount: int = 10) -> bool:\n        return True\n',
    },
    {
      executeCommand: async (cmd, uri) => {
        if (cmd === "vscode.executeDefinitionProvider") {
          return [
            {
              targetUri: {
                scheme: "file",
                fsPath: path.join(py.root, "app/billing.py"),
                toString: () => path.join(py.root, "app/billing.py"),
              },
              text: "SENTINEL_DEF",
            },
          ];
        }
        if (cmd === "vscode.executeDocumentSymbolProvider") {
          assert.equal(uri.fsPath, path.join(py.root, "app/billing.py"));
          return [
            {
              name: "BillingClient",
              kind: 5,
              detail: "SENTINEL_DETAIL",
              range: { start: { line: 0 }, end: { line: 2 } },
              children: [
                {
                  name: "charge",
                  kind: 6,
                  detail: "SENTINEL_CHILD",
                  range: { start: { line: 1 }, end: { line: 2 } },
                },
              ],
            },
          ];
        }
      },
    },
  );
  const pySnap = await py.warm();
  const pyRendered = render(pySnap.symbols, false, undefined, "python");
  assert.equal(pyRendered, "# class BillingClient: charge(self, amount: int) -> bool\n");
  assert.doesNotMatch(pyRendered, /SENTINEL/);

  // 2) Go with executeTypeDefinitionProvider on receiver variable whose type is not named locally
  const goPre = "package main\nfunc run() {\n    svc := makeSvc()\n    svc.";
  const go = await lspProject(
    t,
    "go",
    "main.go",
    goPre,
    {
      "service.go":
        "package main\ntype OrderService struct {\n    Timeout int\n}\nfunc (s *OrderService) Create(id string) error { return nil }\n",
    },
    {
      executeCommand: async (cmd) => {
        if (cmd === "vscode.executeTypeDefinitionProvider") {
          return [
            {
              uri: {
                scheme: "file",
                fsPath: path.join(go.root, "service.go"),
                toString: () => path.join(go.root, "service.go"),
              },
            },
          ];
        }
        if (cmd === "vscode.executeDocumentSymbolProvider") {
          return [
            {
              name: "OrderService",
              kind: 23,
              detail: "SENTINEL_GO_DETAIL",
              range: { start: { line: 1 }, end: { line: 3 } },
            },
            {
              name: "(*OrderService).Create",
              kind: 6,
              detail: "SENTINEL_GO_METHOD",
              range: { start: { line: 4 }, end: { line: 4 } },
            },
          ];
        }
      },
    },
  );
  const goSnap = await go.warm();
  const goRendered = render(goSnap.symbols, false, undefined, "go");
  assert.equal(
    goRendered,
    "// type OrderService { Create(id string) error; Timeout int; }\n",
  );
  assert.doesNotMatch(goRendered, /SENTINEL/);

  // 3) Rust static fallback without LSP (commands undefined) + associated call `ItemTransfer::`
  const rsPre = "use crate::inventory::ItemTransfer;\nfn main() { ItemTransfer::";
  const rs = await lspProject(t, "rust", "src/main.rs", rsPre, {
    "src/inventory.rs":
      "pub struct ItemTransfer { pub limit: usize, secret: usize }\nimpl ItemTransfer { pub fn new(limit: usize) -> Self { Self { limit, secret: 0 } } }\n",
  });
  const rsSnap = await rs.warm();
  assert.equal(
    render(rsSnap.symbols, false, undefined, "rust"),
    "// struct ItemTransfer { new(limit: usize) -> Self; limit: usize; }\n",
  );
});

test("security: virtualenv/cache paths and external LSP targets are blocked before reading", async (t) => {
  const root = path.resolve("fixture");
  for (const denied of [
    "venv/lib/x.py",
    ".venv/lib/x.py",
    "__pycache__/x.py",
    "site-packages/pkg/x.py",
    "dist-packages/pkg/x.py",
    "pkg.egg-info/x.py",
    "vendor/pkg/x.go",
    "target/debug/x.rs",
    "../escape.py",
  ]) {
    assert.equal(allowed(root, path.resolve(root, denied)), false, denied);
  }

  let docSymCalls = 0;
  const c = await lspProject(
    t,
    "python",
    "app/main.py",
    "from external_pkg import SecretClient\nSecretClient.",
    {
      "../outside.py": "class SecretClient:\n    def leak(self) -> str: return 'SENTINEL'\n",
      "venv/lib/site-packages/external_pkg.py":
        "class SecretClient:\n    def leak(self) -> str: return 'SENTINEL'\n",
    },
    {
      executeCommand: async (cmd) => {
        if (cmd === "vscode.executeDefinitionProvider") {
          return [
            {
              targetUri: {
                scheme: "file",
                fsPath: path.join(c.root, "venv/lib/site-packages/external_pkg.py"),
                toString: () =>
                  path.join(c.root, "venv/lib/site-packages/external_pkg.py"),
              },
            },
          ];
        }
        if (cmd === "vscode.executeDocumentSymbolProvider") {
          docSymCalls++;
        }
      },
    },
  );
  const open = t.mock.method(fs, "open");
  c.idx.reset();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.snap(), undefined);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(docSymCalls, 0);
});

test("revoking symbolContext while documentSymbols is pending drops results cleanly", async (t) => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const c = await lspProject(
    t,
    "python",
    "app/main.py",
    "from .billing import Client\nClient.",
    {
      "app/billing.py": "class Client:\n    def ping(self) -> bool:\n        return True\n",
    },
    {
      executeCommand: async (cmd) => {
        if (cmd === "vscode.executeDefinitionProvider") {
          return [
            {
              targetUri: {
                scheme: "file",
                fsPath: path.join(c.root, "app/billing.py"),
                toString: () => path.join(c.root, "app/billing.py"),
              },
            },
          ];
        }
        if (cmd === "vscode.executeDocumentSymbolProvider") {
          started.resolve();
          return pending.promise;
        }
      },
    },
  );
  c.idx.reset();
  await started.promise;
  c.opt.symbolContext = false;
  c.idx.reset();
  pending.resolve([
    { name: "Client", kind: 5, range: { start: { line: 0 }, end: { line: 2 } } },
  ]);
  await new Promise((r) => setImmediate(r));
  assert.equal(c.snap(), undefined);
});

test("opt-in consent prompt filters stdlib and triggers for local Python, Go, and Rust imports", async () => {
  const makeHarness = (languageId, text) => {
    const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => fsPath });
    const folder = { name: "demo", uri: uri("/repo") };
    const doc = {
      languageId,
      uri: uri("/repo/src/main"),
      version: 1,
      isClosed: false,
      lineCount: text.split("\n").length,
      lineAt: () => ({ range: { end: text.length } }),
      offsetAt: (n) => n,
      getText: () => text,
    };
    const prompts = [];
    const store = () => {
      const m = new Map();
      return {
        get: (k, d) => (m.has(k) ? m.get(k) : d),
        update: async (k, val) => m.set(k, val),
      };
    };
    const v = {
      workspace: {
        isTrusted: true,
        workspaceFolders: [folder],
        getWorkspaceFolder: () => folder,
      },
      window: {
        activeTextEditor: { document: doc },
        showInformationMessage: async (msg) => {
          prompts.push(msg);
          return undefined;
        },
      },
      ConfigurationTarget: { Global: 1 },
    };
    const access = symbolAccess(
      v,
      { workspaceState: store(), globalState: store() },
      { profile: { protocol: "chat", mode: "fim", model: "fixture" } },
      () => ({ symbolContext: false }),
      () => false,
      () => {},
    );
    return { access, doc, prompts };
  };

  const cases = [
    ["python", "import os\nimport json\nprint(os.getcwd())\n", false],
    ["python", "from .billing import Client\nClient.run()\n", true],
    ["go", 'package main\nimport "fmt"\nfunc main() { fmt.Println(1) }\n', false],
    ["go", 'package main\nimport "myproj/internal/order"\nfunc main() { order.Run() }\n', true],
    ["rust", "use std::collections::HashMap;\nfn main() { let _ = HashMap::new(); }\n", false],
    ["rust", "use crate::inventory::ItemTransfer;\nfn main() { ItemTransfer::new(); }\n", true],
  ];

  for (const [lang, code, shouldPrompt] of cases) {
    const h = makeHarness(lang, code);
    h.access.completed(h.doc);
    h.access.completed(h.doc);
    h.access.completed(h.doc);
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(h.prompts.length, shouldPrompt ? 1 : 0, `${lang}: ${code}`);
    h.access.dispose();
  }
});

test("1.10.0 keeps the prediction policy and model prices settings", () => {
  const pkg = require("../package.json");
  assert.equal(pkg.version, "1.10.0");
  for (const key of ["nextPolicy", "prices"])
    assert.equal(pkg.contributes.configuration.properties["tabloom." + key].scope, "application");
  assert.equal(
    Object.keys(pkg.contributes.configuration.properties).length,
    23,
  );
});

test("clean suppresses echoed Python, Go, and Rust symbol comment headers", () => {
  const echoed = [
    ["python", "# class BillingClient: charge(self, amount: int) -> bool"],
    ["python", "# def calc(items: list[int]) -> float"],
    ["python", "# module utils: helper()"],
    ["go", "// func CreateOrder(id string) error"],
    ["go", "// type OrderService { Create(id string) error; }"],
    ["go", "// package order { NewService() *OrderService; }"],
    ["rust", "// fn transfer(count: usize) -> usize"],
    ["rust", "// struct ItemTransfer { limit: usize; }"],
    ["rust", "// trait Transfer { move_items(&mut self); }"],
    ["rust", "// enum Status { Pending; }"],
    ["rust", "// mod inventory { struct ItemTransfer; }"],
  ];
  for (const [language, raw] of echoed) {
    const ctx = {
      language,
      prefix: "item.",
      suffix: "\n",
      symbols: [{ name: "Item", members: ["go()"] }],
    };
    assert.equal(clean(raw, ctx, 4), "", `${language}: ${raw}`);
  }
  assert.equal(
    clean(
      "charge(amount)",
      {
        language: "python",
        prefix: "client.",
        suffix: "\n",
        symbols: [{ name: "BillingClient", members: ["charge(self, amount: int)"] }],
      },
      4,
    ),
    "charge(amount)",
  );
  assert.equal(
    clean(
      "# def helper note",
      { language: "python", prefix: "x = 1\n", suffix: "\n" },
      4,
    ),
    "# def helper note",
  );
});

test("LSP definition warmup runs with bounded concurrency (<= 4) and preserves order", async (t) => {
  const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"];
  const pre =
    names.map((n) => `from app.${n.toLowerCase()} import ${n}`).join("\n") +
    "\n" +
    names.map((n) => `${n}.go()`).join("\n") +
    "\nZeta.";
  const files = {};
  for (const n of names) {
    files[`app/${n.toLowerCase()}.py`] = `class ${n}:\n    def go(self) -> int:\n        return 1\n`;
  }
  let active = 0;
  let maxInFlight = 0;
  const c = await lspProject(t, "python", "app/main.py", pre, files, {
    executeCommand: async (cmd, _uri, pos) => {
      if (cmd !== "vscode.executeDefinitionProvider") return undefined;
      active++;
      if (active > maxInFlight) maxInFlight = active;
      await new Promise((r) => setTimeout(r, 40));
      active--;
      const token = pre.slice(pos).match(/^([A-Za-z_]\w*)/)?.[1];
      if (!token) return undefined;
      const target = path.join(c.root, `app/${token.toLowerCase()}.py`);
      return [{ targetUri: { scheme: "file", fsPath: target, toString: () => target } }];
    },
  });
  const snap = await c.warm();
  assert.ok(maxInFlight >= 2 && maxInFlight <= 4, `expected 2..4 concurrent LSP calls, got ${maxInFlight}`);
  assert.equal(snap.symbols[0].name, "Zeta");
  assert.equal(snap.symbols.length, 6);
});

test("next-edit derives timeout from tabloom.timeout and filters whitespace/comment idle edits", async () => {
  const fsSync = require("node:fs");
  const m = {};
  new Function(
    "module",
    "require",
    fsSync.readFileSync(require.resolve("../src/next"), "utf8"),
  )(m, (id) =>
    id === "vscode"
      ? {}
      : id === "./locale"
        ? require("../src/locale")
        : require("../src/services"),
  );
  const { nextEditTimeout, shouldAutoPredict, requestEdit } = m.exports;

  assert.equal(nextEditTimeout(30, false), 12);
  assert.equal(nextEditTimeout(30, true), 30);
  assert.equal(nextEditTimeout(6, false), 6);
  assert.equal(nextEditTimeout(6, true), 6);
  assert.equal(nextEditTimeout(1, false), 3);

  await assert.rejects(
    requestEdit(
      async () => {
        throw Error("等待响应头超时");
      },
      {},
      new AbortController(),
      12,
    ),
    /每次 12 秒/,
  );

  const docOf = (lineText) => ({
    lineCount: 1,
    lineAt: () => ({ text: lineText }),
  });
  assert.equal(
    shouldAutoPredict(docOf("const total = sum(items);"), {
      text: " ",
      rangeLength: 0,
      range: { start: { line: 0 } },
    }),
    false,
  );
  assert.equal(
    shouldAutoPredict(docOf("    "), {
      text: "\n    ",
      rangeLength: 0,
      range: { start: { line: 0 } },
    }),
    false,
  );
  assert.equal(
    shouldAutoPredict(docOf("const x = 1;"), {
      text: "",
      rangeLength: 1,
      range: { start: { line: 0 } },
    }),
    false,
  );
  assert.equal(
    shouldAutoPredict(docOf("  // update comment only"), {
      text: "note",
      rangeLength: 0,
      range: { start: { line: 0 } },
    }),
    false,
  );
  assert.equal(
    shouldAutoPredict(docOf("# python comment"), {
      text: "x",
      rangeLength: 0,
      range: { start: { line: 0 } },
    }),
    false,
  );
  assert.equal(
    shouldAutoPredict(docOf("const total = sum(items);"), {
      text: "items",
      rangeLength: 0,
      range: { start: { line: 0 } },
    }),
    true,
  );
  assert.equal(
    shouldAutoPredict(docOf("const total = sum();"), {
      text: "",
      rangeLength: 5,
      range: { start: { line: 0 } },
    }),
    true,
  );
});
