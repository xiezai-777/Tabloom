"use strict";
const { tr } = require("./locale");
const { complete } = require("./api");

// Keep the original context for cache matching. Trim only the outgoing request.
function tune(p, opt, automatic) {
  if (!p.fast || !automatic || opt.commentMode) return opt;
  return {
    ...opt,
    fast: true,
    delay: Math.min(opt.delay, 120),
    maxLines: 1,
    maxTokens: Math.min(opt.maxTokens, 96),
    crossFile: false,
  };
}
function route(p, opt, ctx) {
  if (!opt.fast || ctx.task === "next-edit") return { profile: p, input: ctx };
  const input = {
    ...ctx,
    prefix: ctx.prefix.slice(-1400),
    suffix: ctx.suffix.slice(0, 320),
  };
  delete input.related;
  return { profile: { ...p, model: p.fastModel || p.model }, input };
}

async function measure(p, opt, ctx, ctrl, record) {
  const { profile, input } = route(p, opt, ctx);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const row = { model: profile.model, protocol: profile.protocol, ok: false };
  try {
    const result = await complete(
      profile,
      opt,
      input,
      ctrl,
      () => {
        row.first ??= elapsed();
        opt.onFirst?.();
      },
      () => {
        row.headers = elapsed();
      },
    );
    row.ok = !!result;
    if (!result && !opt.interactive)
      row.error = tr("无有效补全，请检查模型和输出预算");
    return result;
  } catch (e) {
    row.error = e.message;
    throw e;
  } finally {
    row.ms = elapsed();
    if (!ctrl.signal.aborted || ctrl.signal.reason?.name === "TimeoutError")
      record(row);
  }
}

function recommend(rows) {
  const ok = rows.filter((r) => r.ok);
  if (!ok.length) return tr("先按失败诊断检查连接，再测速。");
  const mean = (k) => Math.round(ok.reduce((n, r) => n + r[k], 0) / ok.length);
  const first = mean("first"),
    total = mean("ms");
  const timeout = Math.min(
    120,
    Math.max(10, Math.ceil((Math.max(...ok.map((r) => r.ms)) * 2) / 1000)),
  );
  const slow = first >= 1500;
  const advice = slow
    ? tr("首字较慢，优先试用非推理或本地模型。")
    : total - first > 800
      ? tr("生成耗时较长，建议开启流式单行补全。")
      : tr("适合短补全。");
  const limits = rows.some((r) => r.error?.includes(tr("超时")))
    ? tr("检查超时请求后重测")
    : tr("超时 ") + timeout + tr(" 秒");
  return (
    advice +
    tr(" 建议等待 ") +
    (slow ? 250 : 120) +
    tr(" ms，") +
    (slow || total - first > 800 ? tr("1 行，96") : tr("2 行，128")) +
    tr(" tokens，") +
    limits +
    tr("。")
  );
}

async function benchmark(p, options, signal, progress) {
  const opt = tune(p, options, true);
  const rows = [];
  for (const prefix of [
    "function add(a, b) {\n  return ",
    "const total = orders.filter(o => o.paid).reduce((sum, o) => ",
    "const byId = new Map(users.map(user => ",
  ]) {
    signal.throwIfAborted();
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await measure(
        p,
        opt,
        {
          language: "javascript",
          prefix,
          suffix: prefix.includes("function") ? ";\n}" : ";",
        },
        ctrl,
        (r) => rows.push(r),
      );
    } catch (e) {
      signal.throwIfAborted();
      if (
        /HTTP 4|HTTP 5|DNS|拒绝连接|证书|超时|refused|certificate|timed out/.test(
          e.message,
        )
      )
        break;
    } finally {
      signal.removeEventListener("abort", abort);
    }
    progress(rows.length);
  }
  signal.throwIfAborted();
  return { rows, advice: recommend(rows) };
}
module.exports = { tune, route, measure, recommend, benchmark };
