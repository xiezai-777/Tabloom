"use strict";
const { recentCompletions } = require("./inline");
/** @typedef {{doc:object, version:number, offset:number, prefix:string, suffix:string, texts:string[], time:number, language?:string, fast?:boolean, styleKey?:string, kind?:string, symbolKey?:string}} Candidate */
function completionCache(v, subscriptions) {
  const { workspace: ws } = v;
  /** @type {Candidate | undefined} */
  let cache;
  const recent = recentCompletions();
  if (ws.onDidCloseTextDocument)
    subscriptions.push(
      ws.onDidCloseTextDocument((doc) => {
        recent.close(doc);
        if (cache?.doc === doc) cache = undefined;
      }),
    );

  function clear() {
    recent.clear();
    cache = undefined;
  }
  subscriptions.push({ dispose: clear });
  return {
    recent,
    clear,
    get cache() {
      return cache;
    },
    set cache(value) {
      cache = value;
    },
  };
}
module.exports = { completionCache };
