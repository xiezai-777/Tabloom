"use strict";

function connectionRequests() {
  const groups = new Map(),
    removing = new Set();
  function abort(id) {
    for (const ctrl of groups.get(id) || []) ctrl.abort();
    groups.delete(id);
  }
  return {
    async run(id, ctrl, task) {
      if (removing.has(id)) ctrl.abort();
      ctrl.signal.throwIfAborted();
      const group = groups.get(id) || new Set();
      groups.set(id, group);
      group.add(ctrl);
      try {
        const result = await task();
        ctrl.signal.throwIfAborted();
        return result;
      } finally {
        group.delete(ctrl);
        if (!group.size && groups.get(id) === group) groups.delete(id);
      }
    },
    abort,
    async removing(ids, task) {
      for (const id of ids) {
        removing.add(id);
        abort(id);
      }
      try {
        return await task();
      } finally {
        for (const id of ids) removing.delete(id);
      }
    },
    dispose() {
      for (const id of groups.keys()) abort(id);
    },
  };
}
module.exports = { connectionRequests };
