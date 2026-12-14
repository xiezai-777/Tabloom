"use strict";
const en = require("./en.json");
let chinese = true;
function setLanguage(language = "en") {
  chinese = /^zh(?:-|$)/i.test(language);
}
function tr(message) {
  return chinese ? message : (en[message] ?? message);
}
function renderHtml(html) {
  return html
    .replace('lang="zh-CN"', chinese ? 'lang="zh-CN"' : 'lang="en"')
    .replace(/{{([^{}]+)}}/g, (_, key) =>
      tr(key)
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;"),
    );
}
module.exports = {
  tr,
  setLanguage,
  renderHtml,
  webMessages: () => (chinese ? {} : en),
};
