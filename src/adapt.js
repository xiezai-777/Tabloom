"use strict";
function snippets(doc, docs, folder, excluded, prefix, suffix, limit = 1600) {
  const root = folder(doc.uri)?.uri.toString();
  if (!root) return [];
  const tokens = (s) => s.match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu) || [];
  const clues = new Set(
    tokens(prefix.slice(-850) + " " + suffix.slice(0, 240)).filter(
      (x) =>
        ![
          "class",
          "null",
          "void",
          "function",
          "const",
          "return",
          "true",
          "false",
          "private",
          "static",
          "public",
          "from",
          "import",
          "this",
          "string",
          "export",
          "let",
          "final",
          "new",
          "var",
        ].includes(x),
    ),
  );
  if (!clues.size) return [];
  const nearby = new Set(tokens(prefix.slice(-160)));
  const items = [];
  for (const other of docs) {
    if (
      other === doc ||
      other.isClosed ||
      other.languageId !== doc.languageId ||
      !["file", "vscode-remote"].includes(other.uri.scheme) ||
      excluded(other) ||
      folder(other.uri)?.uri.toString() !== root
    )
      continue;
    if (other.lineCount > 6000) continue;
    let best = 0,
      center = 0;
    for (let i = 0; i < Math.min(other.lineCount, 1000); i++) {
      const text = other.lineAt(i).text.slice(0, 350);
      let score = 0;
      for (const word of new Set(tokens(text)))
        if (clues.has(word)) score += word.length;
      const name =
        text.match(
          /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|def|fn|func)\s+([\w$]+)/,
        )?.[1] ||
        text.match(
          /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=.*=>/,
        )?.[1];
      if (name && clues.has(name)) score += nearby.has(name) ? 1000 : 500;
      if (score > best) {
        best = score;
        center = i;
      }
    }
    if (!best) continue;
    const lines = [];
    for (
      let i = Math.max(0, center - 1);
      i < Math.min(center + 6, other.lineCount);
      i++
    )
      lines.push(other.lineAt(i).text.slice(0, 300));
    items.push({
      score: best,
      code: lines.join("\n").slice(0, Math.floor(limit / 2)),
    });
  }
  return items
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((x) => x.code);
}
function learn(state) {
  let memory = state.get("adaptive-v1") || {};
  const key = (lang) => "lang:" + lang;
  const read = (lang) => memory[key(lang)] || { short: [0, 0], long: [0, 0] };
  const record = (lang, group, index) => {
    const entry = read(lang);
    entry[group][index]++;
    memory[key(lang)] = entry;
    return state.update("adaptive-v1", memory);
  };
  return {
    read,
    shown: (l, g) => record(l, g, 0),
    accepted: (l, g) => record(l, g, 1),
    clear() {
      memory = {};
      return state.update("adaptive-v1", undefined);
    },
    choose(lang, max) {
      const { short: s, long: l } = read(lang);
      // Explore both lengths initially and periodically retry the less successful one.
      const n = s[0] + l[0],
        rate = (a) => (a[1] + 1) / (a[0] + 2);
      const brief =
        max === 1 ||
        (n < 8 ? n % 2 === 1 : rate(s) > rate(l) !== (n % 8 === 7));
      return { group: brief ? "short" : "long", maxLines: brief ? 1 : max };
    },
  };
}
function feedbackStore({
  commands,
  subscriptions,
  globalState,
  config,
  reset,
}) {
  const learning = learn(globalState);
  const acceptance = new Map();
  const forget = async () => {
    acceptance.clear();
    await learning.clear();
    reset();
  };
  registerLearning();
  function registerLearning() {
    subscriptions.push(
      commands.registerCommand("tabloom.accepted", (id) => {
        const a = acceptance.get(id);
        if (!a || !config().get("adaptive")) return;
        acceptance.delete(id);
        return learning.accepted(a.language, a.group);
      }),
    );
  }
  return { forget, learning, acceptance };
}
module.exports = { learn, snippets, feedbackStore };
