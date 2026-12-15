"use strict";
const messagesByLocale=/*LOCALE*/{};
const tr=message=>messagesByLocale[message]??message;
const vscode = acquireVsCodeApi(),
  $ = (id) => document.getElementById(id);
let profiles = [],
  active,
  id = "",
  seq = 0,
  ids = [],
  timer,
  toast,
  index = -1,
  dirty = false;
const post = (type, data) => vscode.postMessage({ type, id, seq, data });
const useFim = () =>
  ["chat", "ollama"].includes($("protocol").value) && $("mode").value === "fim";
const data = () => ({
  name: $("name").value,
  base: $("base").value,
  auth: $("auth").value,
  key: $("key").value,
  protocol: $("protocol").value,
  model: $("model").value,
  fast: $("fast").checked,
  fastModel: $("fastModel").value.trim(),
  mode: useFim() ? "fim" : "chat",
  addressMode: $("exact").checked ? "exact" : "base",
  modelsPath: $("modelsPath").value.trim(),
  fim:
    useFim() &&
    ($("protocol").value === "chat" && $("fim").value === "prefix"
      ? "prefix"
      : true),
  compat: $("compat").checked,
});
const el = (tag, text) => {
  const x = document.createElement(tag);
  x.textContent = text;
  return x;
};
function notice(text, error = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
  $("notice").hidden = false;
  clearTimeout(toast);
  toast = setTimeout(() => ($("notice").hidden = true), 4600);
}
function hint(text, error = false) {
  $("hint").textContent = text;
  $("hint").classList.toggle("error", error);
}
let testing = false,
  effects = false,
  lastCard;
// Microsoft Codicons, @vscode/codicons 0.0.46-24, original SVG paths.
// https://github.com/microsoft/vscode-codicons · CC BY 4.0
// https://creativecommons.org/licenses/by/4.0/
const paths = {
  key: "M12 5C12 5.552 11.552 6 11 6C10.448 6 10 5.552 10 5C10 4.448 10.448 4 11 4C11.552 4 12 4.448 12 5ZM15 5.5C15 7.981 12.981 10 10.5 10H9.186L8.389 10.775C8.349 10.814 8.302 10.846 8.251 10.87L8.072 10.953C8.006 10.983 7.934 10.999 7.861 10.999H7V12.292C7 12.425 6.947 12.552 6.854 12.646L6.647 12.853C6.553 12.947 6.426 12.999 6.293 12.999H5V14.292C5 14.424 4.947 14.551 4.854 14.645L4.648 14.852C4.554 14.946 4.426 14.999 4.294 14.999H2C1.448 14.997 1 14.548 1 13.998V12.405C1 12.142 1.106 11.884 1.293 11.698L6.19 6.801C6.064 6.381 6 5.945 6 5.5C6 3.019 8.019 1 10.5 1C12.981 1 15 3.019 15 5.5ZM14 5.5C14 3.57 12.43 2 10.5 2C8.57 2 7 3.57 7 5.5C7 5.933 7.078 6.355 7.231 6.755C7.301 6.94 7.257 7.148 7.118 7.288L2 12.406V13.999H4V12.5C4 12.224 4.224 12 4.5 12H6V10.5C6 10.224 6.224 10 6.5 10H7.752L8.634 9.142C8.728 9.051 8.853 9 8.983 9H10.501C12.431 9 14.001 7.43 14.001 5.5H14Z",
  mark: "M9.80307 3.0431C10.0554 3.15525 10.1691 3.45073 10.0569 3.70307L6.05691 12.7031C5.94475 12.9554 5.64927 13.0691 5.39693 12.9569C5.14459 12.8448 5.03094 12.5493 5.14309 12.2969L9.14309 3.29693C9.25525 3.04459 9.55073 2.93094 9.80307 3.0431ZM4.33218 5.3763C4.53857 5.55976 4.55716 5.87579 4.3737 6.08218L2.66898 8L4.3737 9.91782C4.55716 10.1242 4.53857 10.4402 4.33218 10.6237C4.12579 10.8072 3.80975 10.7886 3.6263 10.5822L1.6263 8.33218C1.4579 8.14274 1.4579 7.85726 1.6263 7.66782L3.6263 5.41782C3.80975 5.21143 4.12579 5.19284 4.33218 5.3763ZM11.6678 5.3763C11.8742 5.19284 12.1902 5.21143 12.3737 5.41782L14.3737 7.66782C14.5421 7.85726 14.5421 8.14274 14.3737 8.33218L12.3737 10.5822C12.1902 10.7886 11.8742 10.8072 11.6678 10.6237C11.4614 10.4402 11.4428 10.1242 11.6263 9.91782L13.331 8L11.6263 6.08218C11.4428 5.87579 11.4614 5.55976 11.6678 5.3763Z",
  plug: "M10.723 4H10V1.5C10 1.224 9.776 1 9.5 1C9.224 1 9 1.224 9 1.5V4H7V1.5C7 1.224 6.776 1 6.5 1C6.224 1 6 1.224 6 1.5V4H5.277C4.573 4 4 4.573 4 5.278V8C4 10.036 5.529 11.722 7.5 11.969V14.5C7.5 14.776 7.724 15 8 15C8.276 15 8.5 14.776 8.5 14.5V11.969C10.471 11.722 12 10.037 12 8V5.278C12 4.573 11.427 4 10.723 4ZM11 8C11 9.654 9.654 11 8 11C6.346 11 5 9.654 5 8V5.278C5 5.125 5.124 5 5.277 5H10.722C10.875 5 10.999 5.125 10.999 5.278V8H11Z",
  prefs:
    "M6 9.5C6.93191 9.5 7.71496 10.1374 7.93699 11L13.5 11C13.7761 11 14 11.2239 14 11.5C14 11.7455 13.8231 11.9496 13.5899 11.9919L13.5 12L7.93673 12.001C7.71435 12.8631 6.93155 13.5 6 13.5C5.06845 13.5 4.28565 12.8631 4.06327 12.001L2.5 12C2.22386 12 2 11.7761 2 11.5C2 11.2545 2.17688 11.0504 2.41012 11.0081L2.5 11L4.06301 11C4.28504 10.1374 5.06809 9.5 6 9.5ZM6 10.5C5.44772 10.5 5 10.9477 5 11.5C5 12.0523 5.44772 12.5 6 12.5C6.55228 12.5 7 12.0523 7 11.5C7 10.9477 6.55228 10.5 6 10.5ZM10 2.5C10.9319 2.5 11.715 3.13738 11.937 3.99998L13.5 4C13.7761 4 14 4.22386 14 4.5C14 4.74546 13.8231 4.94961 13.5899 4.99194L13.5 5L11.9367 5.00102C11.7144 5.86312 10.9316 6.5 10 6.5C9.06845 6.5 8.28565 5.86312 8.06327 5.00102L2.5 5C2.22386 5 2 4.77614 2 4.5C2 4.25454 2.17688 4.05039 2.41012 4.00806L2.5 4L8.06301 3.99998C8.28504 3.13738 9.06809 2.5 10 2.5ZM10 3.5C9.44772 3.5 9 3.94772 9 4.5C9 5.05228 9.44772 5.5 10 5.5C10.5523 5.5 11 5.05228 11 4.5C11 3.94772 10.5523 3.5 10 3.5Z",
  spark:
    "M5.46524 9.82962C5.62134 9.94037 5.80806 9.99974 5.99946 9.99948C6.19151 10.0003 6.37897 9.94082 6.53546 9.82948C6.69223 9.71378 6.81095 9.55398 6.87646 9.37048L7.22346 8.30348C7.3077 8.05191 7.44906 7.82327 7.63646 7.63548C7.82305 7.44851 8.05078 7.30776 8.30146 7.22448L9.38746 6.87148C9.56665 6.80759 9.72173 6.68989 9.83146 6.53448C9.94145 6.37908 10.0005 6.19337 10.0005 6.00298C10.0005 5.81259 9.94145 5.62689 9.83146 5.47148C9.71293 5.30613 9.54426 5.18339 9.35046 5.12148L8.28146 4.77548C8.02989 4.69238 7.80123 4.55163 7.61371 4.36447C7.4262 4.1773 7.28503 3.9489 7.20146 3.69748L6.84846 2.61348C6.78519 2.43423 6.66777 2.27908 6.51246 2.16948C6.35557 2.06133 6.16951 2.00342 5.97896 2.00342C5.78841 2.00342 5.60235 2.06133 5.44546 2.16948C5.28572 2.28196 5.16594 2.44237 5.10346 2.62748L4.74846 3.71748C4.66476 3.96155 4.52691 4.18351 4.34524 4.36673C4.16358 4.54996 3.9428 4.6897 3.69946 4.77548L2.61546 5.12648C2.43437 5.19048 2.27775 5.30937 2.16743 5.4666C2.05712 5.62383 1.99859 5.81155 2.00003 6.00361C2.00146 6.19568 2.06277 6.38251 2.17541 6.53808C2.28806 6.69364 2.44643 6.81019 2.62846 6.87148L3.69546 7.21848C3.94767 7.30297 4.17673 7.44506 4.36446 7.63348C4.41519 7.6837 4.46262 7.73715 4.50646 7.79348C4.62481 7.94615 4.71614 8.11797 4.77646 8.30148L5.12846 9.38148C5.19143 9.56222 5.30914 9.71886 5.46524 9.82962ZM4.00746 6.26448L3.15246 5.99948L4.01646 5.71848C4.41071 5.58184 4.76826 5.35637 5.06146 5.05948C5.35281 4.76039 5.57294 4.39943 5.70546 4.00348L5.97046 3.14448L6.25046 4.00648C6.38349 4.40638 6.60809 4.76969 6.90636 5.06744C7.20463 5.36519 7.56833 5.58915 7.96846 5.72148L8.84846 5.99048L7.98746 6.27048C7.58707 6.40272 7.22321 6.62691 6.92505 6.92507C6.62689 7.22324 6.4027 7.58709 6.27046 7.98748L6.00546 8.84448L5.72646 7.98548C5.63026 7.69329 5.48483 7.41968 5.29646 7.17648C5.22699 7.08766 5.15254 7.00286 5.07346 6.92248C4.7738 6.62366 4.4089 6.39842 4.00746 6.26448ZM10.5344 13.8515C10.6703 13.9477 10.8328 13.9994 10.9994 13.9995C11.1642 13.998 11.3245 13.9456 11.4584 13.8495C11.5979 13.751 11.7029 13.611 11.7584 13.4495L12.0064 12.6875C12.0595 12.529 12.1485 12.385 12.2664 12.2665C12.3837 12.148 12.5277 12.0592 12.6864 12.0075L13.4584 11.7555C13.6161 11.701 13.7528 11.5985 13.8494 11.4625C13.9227 11.3595 13.9706 11.2405 13.9891 11.1154C14.0076 10.9903 13.9962 10.8626 13.9558 10.7428C13.9154 10.623 13.8472 10.5144 13.7567 10.4261C13.6662 10.3377 13.5561 10.272 13.4354 10.2345L12.6714 9.98548C12.5132 9.93291 12.3695 9.8443 12.2514 9.72663C12.1334 9.60896 12.0444 9.46547 11.9914 9.30748L11.7394 8.53348C11.685 8.37623 11.5825 8.24011 11.4464 8.14448C11.3443 8.07153 11.2266 8.02359 11.1026 8.00453C10.9787 7.98547 10.8519 7.99582 10.7327 8.03475C10.6135 8.07369 10.5051 8.1401 10.4163 8.22865C10.3274 8.31719 10.2607 8.42538 10.2214 8.54448L9.97435 9.30648C9.92207 9.46413 9.83452 9.60777 9.71835 9.72648C9.60382 9.84272 9.46428 9.9313 9.31035 9.98548L8.53435 10.2385C8.41689 10.2793 8.31057 10.347 8.22382 10.4361C8.13708 10.5252 8.0723 10.6333 8.03464 10.7518C7.99698 10.8704 7.98746 10.996 8.00686 11.1189C8.02625 11.2417 8.07401 11.3583 8.14635 11.4595C8.24456 11.5993 8.38462 11.7044 8.54635 11.7595L9.30935 12.0065C9.46821 12.0599 9.61262 12.1492 9.73135 12.2675C9.84958 12.3857 9.93801 12.5304 9.98935 12.6895L10.2424 13.4635C10.2971 13.6199 10.3992 13.7555 10.5344 13.8515ZM9.62035 11.0585L9.44235 10.9995L9.62635 10.9355C9.92811 10.8305 10.2018 10.6578 10.4264 10.4305C10.6528 10.2015 10.8238 9.92374 10.9264 9.61848L10.9844 9.44048L11.0434 9.62148C11.1453 9.92819 11.3175 10.2069 11.5461 10.4353C11.7748 10.6638 12.0536 10.8357 12.3604 10.9375L12.5554 11.0005L12.3754 11.0595C12.068 11.1617 11.7888 11.3344 11.5601 11.5637C11.3314 11.7931 11.1596 12.0728 11.0584 12.3805L10.9994 12.5615L10.9414 12.3805C10.84 12.0721 10.6676 11.7919 10.4382 11.5623C10.2088 11.3326 9.92863 11.1601 9.62035 11.0585Z",
  plus: "M8 1.5C8 1.22386 7.77614 1 7.5 1C7.22386 1 7 1.22386 7 1.5V7H1.5C1.22386 7 1 7.22386 1 7.5C1 7.77614 1.22386 8 1.5 8H7V13.5C7 13.7761 7.22386 14 7.5 14C7.77614 14 8 13.7761 8 13.5V8H13.5C13.7761 8 14 7.77614 14 7.5C14 7.22386 13.7761 7 13.5 7H8V1.5Z",
  trash:
    "M14 2H10C10 0.897 9.103 0 8 0C6.897 0 6 0.897 6 2H2C1.724 2 1.5 2.224 1.5 2.5C1.5 2.776 1.724 3 2 3H2.54L3.349 12.708C3.456 13.994 4.55 15 5.84 15H10.159C11.449 15 12.543 13.993 12.65 12.708L13.459 3H13.999C14.275 3 14.499 2.776 14.499 2.5C14.499 2.224 14.275 2 13.999 2H14ZM8 1C8.551 1 9 1.449 9 2H7C7 1.449 7.449 1 8 1ZM11.655 12.625C11.591 13.396 10.934 14 10.16 14H5.841C5.067 14 4.41 13.396 4.346 12.625L3.544 3H12.458L11.656 12.625H11.655ZM7 5.5V11.5C7 11.776 6.776 12 6.5 12C6.224 12 6 11.776 6 11.5V5.5C6 5.224 6.224 5 6.5 5C6.776 5 7 5.224 7 5.5ZM10 5.5V11.5C10 11.776 9.776 12 9.5 12C9.224 12 9 11.776 9 11.5V5.5C9 5.224 9.224 5 9.5 5C9.776 5 10 5.224 10 5.5Z",
  refresh:
    "M3 8C3 5.23858 5.23858 3 8 3C9.63527 3 11.0878 3.78495 12.0005 5H10C9.72386 5 9.5 5.22386 9.5 5.5C9.5 5.77614 9.72386 6 10 6H12.8904C12.8973 6.00014 12.9041 6.00014 12.911 6H13C13.2761 6 13.5 5.77614 13.5 5.5V2.5C13.5 2.22386 13.2761 2 13 2C12.7239 2 12.5 2.22386 12.5 2.5V4.03138C11.4009 2.78613 9.79253 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14C11.1301 14 13.6999 11.6035 13.9756 8.54488C14.0003 8.26985 13.7975 8.0268 13.5225 8.00202C13.2474 7.97723 13.0044 8.1801 12.9796 8.45512C12.75 11.003 10.6079 13 8 13C5.23858 13 3 10.7614 3 8Z",
  down: "M3.14598 5.85423L7.64598 10.3542C7.84098 10.5492 8.15798 10.5492 8.35298 10.3542L12.853 5.85423C13.048 5.65923 13.048 5.34223 12.853 5.14723C12.658 4.95223 12.341 4.95223 12.146 5.14723L7.99998 9.29323L3.85398 5.14723C3.65898 4.95223 3.34198 4.95223 3.14698 5.14723C2.95198 5.34223 2.95098 5.65923 3.14598 5.85423Z",
  right:
    "M6.14601 3.14579C5.95101 3.34079 5.95101 3.65779 6.14601 3.85279L10.292 7.99879L6.14601 12.1448C5.95101 12.3398 5.95101 12.6568 6.14601 12.8518C6.34101 13.0468 6.65801 13.0468 6.85301 12.8518L11.353 8.35179C11.548 8.15679 11.548 7.83979 11.353 7.64478L6.85301 3.14479C6.65801 2.94979 6.34101 2.95079 6.14601 3.14579Z",
  pulse:
    "M8 1C4.14 1 1 4.14 1 8C1 11.86 4.14 15 8 15C11.86 15 15 11.86 15 8C15 4.14 11.86 1 8 1ZM8 14C4.691 14 2 11.309 2 8C2 4.691 4.691 2 8 2C11.309 2 14 4.691 14 8C14 11.309 11.309 14 8 14ZM10.712 8C10.712 8.153 10.63 8.294 10.498 8.371L6.964 10.413C6.536 10.66 6 10.351 6 9.857V6.144C6 5.649 6.536 5.34 6.964 5.588L10.498 7.63C10.631 7.707 10.712 7.847 10.712 8Z",
  ollama:
    "M12 11.5C12 11.5989 11.9707 11.6956 11.9157 11.7778C11.8608 11.86 11.7827 11.9241 11.6913 11.9619C11.6 11.9998 11.4994 12.0097 11.4025 11.9904C11.3055 11.9711 11.2164 11.9235 11.1464 11.8536C11.0765 11.7836 11.0289 11.6945 11.0096 11.5975C10.9903 11.5006 11.0002 11.4 11.0381 11.3087C11.0759 11.2173 11.14 11.1392 11.2222 11.0843C11.3044 11.0293 11.4011 11 11.5 11C11.6326 11 11.7598 11.0527 11.8536 11.1464C11.9473 11.2402 12 11.3674 12 11.5ZM11.5 8C11.5989 8 11.6956 7.97068 11.7778 7.91573C11.86 7.86079 11.9241 7.7827 11.9619 7.69134C11.9998 7.59998 12.0097 7.49945 11.9904 7.40245C11.9711 7.30546 11.9235 7.21637 11.8536 7.14645C11.7836 7.07652 11.6945 7.0289 11.5975 7.00961C11.5006 6.99031 11.4 7.00022 11.3087 7.03806C11.2173 7.0759 11.1392 7.13999 11.0843 7.22221C11.0293 7.30444 11 7.40111 11 7.5C11 7.63261 11.0527 7.75979 11.1464 7.85355C11.2402 7.94732 11.3674 8 11.5 8ZM14 4.5C13.999 4.87026 13.86 5.22685 13.61 5.5C13.86 5.77315 13.999 6.12974 14 6.5V8.5C13.999 8.87026 13.86 9.22685 13.61 9.5C13.86 9.77315 13.999 10.1297 14 10.5V12.5C14 12.8978 13.842 13.2794 13.5607 13.5607C13.2794 13.842 12.8978 14 12.5 14H3.5C3.10218 14 2.72064 13.842 2.43934 13.5607C2.15804 13.2794 2 12.8978 2 12.5V10.5C2.00097 10.1297 2.14003 9.77315 2.39 9.5C2.14003 9.22685 2.00097 8.87026 2 8.5V6.5C2.00097 6.12974 2.14003 5.77315 2.39 5.5C2.14003 5.22685 2.00097 4.87026 2 4.5V2.5C2 2.10218 2.15804 1.72064 2.43934 1.43934C2.72064 1.15804 3.10218 1 3.5 1H12.5C12.8978 1 13.2794 1.15804 13.5607 1.43934C13.842 1.72064 14 2.10218 14 2.5V4.5ZM3 4.5C3 4.63261 3.05268 4.75979 3.14645 4.85355C3.24021 4.94732 3.36739 5 3.5 5H12.5C12.6326 5 12.7598 4.94732 12.8536 4.85355C12.9473 4.75979 13 4.63261 13 4.5V2.5C13 2.36739 12.9473 2.24021 12.8536 2.14645C12.7598 2.05268 12.6326 2 12.5 2H3.5C3.36739 2 3.24021 2.05268 3.14645 2.14645C3.05268 2.24021 3 2.36739 3 2.5V4.5ZM12.5 6H3.5C3.36739 6 3.24021 6.05268 3.14645 6.14645C3.05268 6.24021 3 6.36739 3 6.5V8.5C3 8.63261 3.05268 8.75979 3.14645 8.85355C3.24021 8.94732 3.36739 9 3.5 9H12.5C12.6326 9 12.7598 8.94732 12.8536 8.85355C12.9473 8.75979 13 8.63261 13 8.5V6.5C13 6.36739 12.9473 6.24021 12.8536 6.14645C12.7598 6.05268 12.6326 6 12.5 6ZM13 10.5C13 10.3674 12.9473 10.2402 12.8536 10.1464C12.7598 10.0527 12.6326 10 12.5 10H3.5C3.36739 10 3.24021 10.0527 3.14645 10.1464C3.05268 10.2402 3 10.3674 3 10.5V12.5C3 12.6326 3.05268 12.7598 3.14645 12.8536C3.24021 12.9473 3.36739 13 3.5 13H12.5C12.6326 13 12.7598 12.9473 12.8536 12.8536C12.9473 12.7598 13 12.6326 13 12.5V10.5ZM11.5 4C11.5989 4 11.6956 3.97068 11.7778 3.91573C11.86 3.86079 11.9241 3.7827 11.9619 3.69134C11.9998 3.59998 12.0097 3.49945 11.9904 3.40245C11.9711 3.30546 11.9235 3.21637 11.8536 3.14645C11.7836 3.07652 11.6945 3.0289 11.5975 3.00961C11.5006 2.99031 11.4 3.00022 11.3087 3.03806C11.2173 3.0759 11.1392 3.13999 11.0843 3.22221C11.0293 3.30444 11 3.40111 11 3.5C11 3.63261 11.0527 3.75979 11.1464 3.85355C11.2402 3.94732 11.3674 4 11.5 4Z",
  messages:
    "M1 4.5C1 3.11929 2.11929 2 3.5 2H12.5C13.8807 2 15 3.11929 15 4.5V9.5C15 10.8807 13.8807 12 12.5 12H8.68787L5.62533 14.6797C4.99168 15.2342 4 14.7842 4 13.9422V12H3.5C2.11929 12 1 10.8807 1 9.5V4.5ZM3.5 3C2.67157 3 2 3.67157 2 4.5V9.5C2 10.3284 2.67157 11 3.5 11H5V13.8981L8.31213 11H12.5C13.3284 11 14 10.3284 14 9.5V4.5C14 3.67157 13.3284 3 12.5 3H3.5Z",
  responses:
    "M4.69684 5.04043C4.44303 4.93166 4.14909 5.04923 4.04031 5.30305C3.93153 5.55686 4.04911 5.8508 4.30292 5.95958L7.49988 7.3297V10.5C7.49988 10.7761 7.72374 11 7.99988 11C8.27603 11 8.49988 10.7761 8.49988 10.5V7.3297L11.6968 5.95958C11.9507 5.8508 12.0682 5.55686 11.9595 5.30305C11.8507 5.04923 11.5567 4.93166 11.3029 5.04043L7.99988 6.45602L4.69684 5.04043ZM9.07694 1.37855C8.38373 1.11193 7.61627 1.11193 6.92306 1.37855L1.96153 3.28683C1.38224 3.50964 1 4.06619 1 4.68685V11.3133C1 11.9339 1.38224 12.4905 1.96153 12.7133L6.92306 14.6216C7.61627 14.8882 8.38373 14.8882 9.07694 14.6216L14.0385 12.7133C14.6178 12.4905 15 11.9339 15 11.3133V4.68685C15 4.06619 14.6178 3.50964 14.0385 3.28683L9.07694 1.37855ZM7.28204 2.3119C7.74418 2.13415 8.25582 2.13415 8.71796 2.3119L13.6795 4.22018C13.8726 4.29445 14 4.47997 14 4.68685V11.3133C14 11.5201 13.8726 11.7057 13.6795 11.7799L8.71796 13.6882C8.25582 13.866 7.74418 13.866 7.28204 13.6882L2.32051 11.7799C2.12741 11.7057 2 11.5201 2 11.3133V4.68685C2 4.47997 2.12741 4.29445 2.32051 4.22018L7.28204 2.3119Z",
  chat: "M14.56 7.44049C14.28 7.16049 13.9 7.00049 13.5 7.00049H13V4.00049C13 2.90049 12.1 2.00049 11 2.00049H3C1.9 2.00049 1 2.90049 1 4.00049V9.00049C1 10.1005 1.9 11.0005 3 11.0005V12.0005C3 12.8205 3.93 13.2905 4.59 12.8105L7 11.0505V11.5005C7 11.9005 7.16 12.2805 7.44 12.5605C7.72 12.8405 8.1 13.0005 8.5 13.0005H10.29L12.15 14.8505C12.19 14.9005 12.25 14.9405 12.31 14.9605C12.37 14.9905 12.43 15.0005 12.5 15.0005C12.57 15.0005 12.63 14.9905 12.69 14.9605C12.78 14.9205 12.86 14.8605 12.92 14.7805C12.97 14.7005 13 14.6005 13 14.5005V13.0005H13.5C13.9 13.0005 14.28 12.8405 14.56 12.5605C14.84 12.2805 15 11.9005 15 11.5005V8.50049C15 8.10049 14.84 7.72049 14.56 7.44049ZM6.75 10.0005L4 12.0005V10.0005H3C2.45 10.0005 2 9.55049 2 9.00049V4.00049C2 3.45049 2.45 3.00049 3 3.00049H11C11.55 3.00049 12 3.45049 12 4.00049V7.00049H8.5C8.1 7.00049 7.72 7.16049 7.44 7.44049C7.16 7.72049 7 8.10049 7 8.50049V10.0005H6.75ZM14 11.5005C14 11.6305 13.95 11.7605 13.85 11.8505C13.76 11.9505 13.63 12.0005 13.5 12.0005H12.5C12.37 12.0005 12.24 12.0505 12.15 12.1505C12.05 12.2405 12 12.3705 12 12.5005V13.2905L10.85 12.1505C10.81 12.1005 10.75 12.0605 10.69 12.0405C10.63 12.0105 10.57 12.0005 10.5 12.0005H8.5C8.37 12.0005 8.24 11.9505 8.15 11.8505C8.05 11.7605 8 11.6305 8 11.5005V8.50049C8 8.37049 8.05 8.24049 8.15 8.15049C8.24 8.05049 8.37 8.00049 8.5 8.00049H13.5C13.63 8.00049 13.76 8.05049 13.85 8.15049C13.95 8.24049 14 8.37049 14 8.50049V11.5005Z",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const d = document.createElementNS(svg.namespaceURI, "path");
  d.setAttribute("d", paths[name] || paths.responses);
  svg.append(d);
  return svg;
}
for (const i of document.querySelectorAll("[data-i]"))
  i.append(icon(i.dataset.i));
const pages = {
  connectionsTab: "connections",
  prefsTab: "preferences",
  smartTab: "smart",
};
for (const key of Object.keys(pages))
  $(key).onclick = () => {
    window.scrollTo(0, 0);
    for (const [btn, page] of Object.entries(pages)) {
      $(page).hidden = btn !== key;
      $(btn).setAttribute("aria-pressed", String(btn === key));
    }
  };
if (/mac/i.test(navigator.platform)) {
  $("triggerKey").textContent = "Cmd+Alt+Space";
  $("nextKey").textContent = "Cmd+Alt+N";
  $("wordKey").textContent = "⌥ + →";
  $("lineKey").textContent = "⌘ + ⌥ + →";
  $("cycleKey").textContent = "⌥ + [ / ]";
}
let defaultPrompt = "";
function counter() {
  $("counter").textContent = $("systemPrompt").value.length + " / 4000";
}
$("systemPrompt").oninput = counter;
$("restore").onclick = () => {
  $("systemPrompt").value = defaultPrompt;
  counter();
};
$("example").onclick = () => {
  $("systemPrompt").value =
    tr("使用项目已有的 Java 版本和 API。优先复用当前类中的字段、方法和常量。避免引入新依赖，不确定时不要猜测方法名。必要的注释使用简体中文。");
  counter();
};
function plot(values) {
  const canvas = $("chart"),
    has = values.length > 1;
  canvas.hidden = !has;
  $("empty").hidden = has;
  if (!has) return;
  const c = canvas.getContext("2d"),
    { width: w, height: h } = canvas;
  const color = getComputedStyle(document.body)
    .getPropertyValue("--chart")
    .trim();
  c.clearRect(0, 0, w, h);
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.globalAlpha = 0.18;
  for (const y of [16, h / 2, h - 12]) {
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
  c.globalAlpha = 1;
  const min = Math.min(...values),
    max = Math.max(...values),
    diff = Math.max(max - min, 10);
  const pts = values.map((v, n) => [
    8 + (n * (w - 16)) / (values.length - 1),
    h / 2 - ((v - (max + min) / 2) * (h - 44)) / diff,
  ]);
  const line = new Path2D();
  line.moveTo(...pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i],
      [prevX, prevY] = pts[i - 1];
    const mid = (prevX + x) / 2;
    if (effects) line.bezierCurveTo(mid, prevY, mid, y, x, y);
    else line.lineTo(x, y);
  }
  if (effects) {
    const area = new Path2D(line);
    area.lineTo(pts.at(-1)[0], h);
    area.lineTo(pts[0][0], h);
    area.closePath();
    const fill = c.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, color);
    fill.addColorStop(1, "transparent");
    c.fillStyle = fill;
    c.globalAlpha = 0.24;
    c.fill(area);
    c.globalAlpha = 1;
  }
  c.lineWidth = 4;
  c.lineJoin = "round";
  c.stroke(line);
  c.fillStyle = color;
  c.beginPath();
  c.arc(...pts.at(-1), 6, 0, 2 * Math.PI);
  c.fill();
  canvas.title =
    tr("最近 ") + values.length + tr(" 次非空响应 · ") + min + "–" + max + " ms";
}
let speedId = "";
function timing(row) {
  const ms = (t) => (t == null ? "—" : t + " ms");
  return (
    tr("响应头 ") +
    ms(row.headers) +
    tr(" · 首字 ") +
    ms(row.first) +
    tr(" · 总计 ") +
    ms(row.ms)
  );
}
function speedUI(item) {
  $("speed").disabled = !speedId && (dirty || !item || testing);
  $("speed").textContent = speedId ? tr("停止测速") : tr("模型测速");
  const target = (item?.fast && item.fastModel) || item?.model;
  $("speedTarget").textContent = dirty
    ? tr("保存后测速")
    : target
      ? target + tr(" · 最多 3 次请求")
      : "";
}
function render() {
  const item = profiles.find((p) => p.id === id);
  $("count").textContent = profiles.length;
  $("current").textContent = dirty
    ? tr("未保存")
    : item && id === active
      ? tr("当前使用")
      : "";
  $("current").classList.toggle("draft", dirty);
  $("profiles").replaceChildren();
  $("savedHeading").hidden = !profiles.length;
  $("profiles").hidden = !profiles.length;
  $("starters").hidden = !!item;
  $("goals").hidden = !!item;
  for (const p of profiles) {
    const btn = el("button", "");
    btn.className = "entry" + (p.id === id ? " active" : "");
    if (p.id === id && lastCard && lastCard !== id)
      btn.classList.add("switched");
    btn.setAttribute("aria-pressed", String(p.id === id));
    const symbol = el("span", "");
    symbol.className = "symbol " + p.protocol;
    symbol.append(icon(p.protocol));
    const text = el("span", "");
    text.append(el("strong", p.name), el("small", p.model));
    btn.append(symbol, text);
    btn.title = p.name + " · " + p.model;
    if (p.id === active) {
      const dot = el("span", "");
      dot.className = "dot";
      dot.title = tr("当前使用");
      btn.append(dot);
    }
    btn.onclick = () => {
      $("connectionsTab").click();
      if (p.id !== id) edit(p);
    };
    $("profiles").append(btn);
  }
  lastCard = id;
  $("remove").hidden = $("test").hidden = !item;
  $("use").hidden = !item || id === active || dirty;
  $("test").disabled = dirty || testing || !!speedId;
  $("test").title = dirty ? tr("请先保存修改") : tr("调用模型，可能计费");
  $("stats").replaceChildren();
  document.querySelector(".metrics").hidden = !item;
  const s = item?.stats;
  speedUI(item);
  const u=s?.usage;
  $("usage").textContent=u?[
    tr("停键至建议就绪 P50 / P95 ")+(u.p50==null?"—":u.p50+" / "+u.p95+" ms"),
    tr("采纳 ")+u.accepted+" / "+u.ready+" ("+(u.ready?Math.round(u.accepted*100/u.ready)+"%":"—")+")",
    u.chars+tr(" 个字符"),
    tr("每次采纳的按需请求 ")+(u.accepted?(u.calls/u.accepted).toFixed(2):"—"),
  ].join("  ·  "):"";
  const scenes = {
    auto: tr("自动补全"),
    manual: tr("手动补全"),
    comment: tr("注释续写"),
    code: tr("注释生成代码"),
  };
  $("history").hidden = !s?.history?.length;
  $("breakdown").replaceChildren(
    ...(s?.history || []).map((r) =>
      el(
        "p",
        [
          r.model,
          scenes[r.scene],
          tr("采纳 ") +
            r.accepted +
            "/" +
            r.ready +
            (r.ready
              ? " (" + Math.round((100 * r.accepted) / r.ready) + "%)"
              : ""),
          r.chars + tr(" 个字符"),
          tr("按需请求 ") + r.calls,
          "P50 / P95 " +
            (r.samples
              ? r.p50 + " / " + r.p95 + " ms (n=" + r.samples + ")"
              : "—"),
        ].join(" · "),
      ),
    ),
  );
  const problem = s?.failure;
  $("lastFailure").hidden = !problem;
  $("lastFailure").textContent = problem
    ? tr("最近失败 · ") +
      problem.protocol +
      " · " +
      problem.model +
      " · " +
      problem.error +
      " · " +
      timing(problem)
    : "";
  $("subject").textContent = item
    ? item.fast && item.fastModel
      ? tr("全部模型")
      : item.model
    : "";
  plot(s?.series || []);
  for (const [label, value] of [
    [tr("首字均值"), s?.first],
    [tr("平均耗时"), s?.avg],
    [tr("P95 耗时"), s?.p95],
    [tr("非空响应"), s ? s.ok + " / " + s.count : null],
  ]) {
    const box = el("div", ""),
      num = el("strong", value ?? "—");
    if (typeof value === "number") num.append(el("small", " ms"));
    box.append(el("small", label), num);
    $("stats").append(box);
  }
}
function sync() {
  const type = $("protocol").value;
  $("fastField").hidden = !$("fast").checked;
  $("secret").hidden = $("auth").value === "无认证";
  $("modeBox").hidden = !["chat", "ollama"].includes(type);
  $("fimBox").hidden = type !== "chat" || !useFim();
  $("compatBox").hidden = useFim() || !["responses", "chat"].includes(type);
  $("base").placeholder =
    type === "ollama" ? "http://127.0.0.1:11434" : "https://example.com/v1";
}
let confirmation;
function closeCheck() {
  confirmation = undefined;
  $("addressCheck").hidden = true;
  $("connectionActions").hidden = false;
}
$("cancelAddress").onclick = () => cancel();
$("approveAddress").onclick = () => {
  if (!confirmation) return;
  const { action, token } = confirmation;
  closeCheck();
  vscode.postMessage({
    type: action,
    id,
    seq,
    token,
    manual: true,
    data: data(),
  });
};
function cancel() {
  closeCheck();
  seq++;
  post("cancel");
  clearTimeout(timer);
  ids = [];
  $("modelChoices").replaceChildren();
  $("modelCount").textContent = "";
  hint("");
  hide();
  $("fetch").disabled = false;
}
function clearSpeed() {
  if (speedId) post("stopSpeed");
  speedId = "";
  $("speedReport").replaceChildren();
}
let trustedTarget;
function target() {
  const { base, protocol, auth, mode, addressMode, modelsPath, fim } = data();
  return JSON.stringify([
    base.trim(),
    protocol,
    auth,
    mode,
    addressMode,
    modelsPath,
    fim,
  ]);
}
function edit(p) {
  $("test").classList.toggle("passed", false);
  clearSpeed();
  cancel();
  dirty = false;
  id = p?.id || "";
  $("connection").reset();
  document.querySelector("details").open = false;
  $("key").value = "";
  for (const k of ["name", "auth", "protocol", "base", "modelsPath", "model"])
    if (p?.[k]) $(k).value = p[k];
  $("fast").checked = !!p?.fast;
  $("fastModel").value = p?.fastModel || "";
  $("exact").checked = (p?.addressMode || p?.mode) === "exact";
  $("compat").checked = !!p?.compat;
  $("mode").value = !p || p.mode === "fim" || p.fim ? "fim" : "chat";
  $("fim").value = p?.fim === "prefix" ? "prefix" : "standard";
  preset = undefined;
  $("connection").classList.toggle("simple", !p);
  $("applyGoal").hidden = $("switchChat").hidden = true;
  $("plan").textContent = tr("选择场景预览连接参数，或手动填写。");
  $("title").textContent = p ? tr("编辑连接") : tr("新建连接");
  $("key").placeholder = p?.hasKey ? tr("留空沿用") : tr("输入 Key");
  hint(p?.hasQuery ? tr("地址含参数，请用快速配置") : "");
  sync();
  render();
  trustedTarget = p && !p.hasQuery ? target() : undefined;
  if (trustedTarget) queue();
}
function canReuseKey() {
  const saved = profiles.find((p) => p.id === id);
  if (
    !saved?.hasKey ||
    saved.auth !== $("auth").value ||
    saved.protocol !== $("protocol").value
  )
    return false;
  return sameOrigin(saved);
}
function sameOrigin(saved) {
  try {
    return new URL(saved.base).origin === new URL($("base").value).origin;
  } catch {
    return false;
  }
}
function queue() {
  cancel();
  const d = data();
  if (
    !d.base.trim() ||
    !$("base").validity.valid ||
    (!d.key && d.auth !== "无认证" && !canReuseKey())
  )
    return;
  if (trustedTarget !== target()) {
    const saved = profiles.find((p) => p.id === id);
    if (saved && sameOrigin(saved)) hint(tr("地址已修改，保存后生效"));
    else hint(tr("地址未确认，请先保存确认或手动刷新模型"), !!saved);
    return;
  }
  timer = setTimeout(() => fetchList(false), 500);
}
function fetchList(manual) {
  if (!manual && trustedTarget !== target()) return;
  cancel();
  $("fetch").disabled = true;
  if (manual) hint(tr("加载中…"));
  vscode.postMessage({ type: "models", id, seq, manual, data: data() });
}
function hide() {
  $("results").hidden = true;
  $("model").setAttribute("aria-expanded", "false");
  index = -1;
}
function show(all = false) {
  const box = $("results"),
    query = all ? "" : $("model").value.toLowerCase();
  box.replaceChildren();
  index = -1;
  for (const key of ids
    .filter((k) => k.toLowerCase().includes(query))
    .slice(0, 200)) {
    const b = el("button", key);
    b.type = "button";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", String(key === $("model").value));
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      $("model").value = key;
      clearSpeed();
      $("test").classList.toggle("passed", false);
      dirty = true;
      render();
      hide();
    };
    box.append(b);
  }
  box.hidden = !box.childElementCount;
  const rect = $("model").getBoundingClientRect();
  box.classList.toggle(
    "above",
    innerHeight - rect.bottom < 220 && rect.top > 230,
  );
  $("model").setAttribute("aria-expanded", String(!box.hidden));
}
$("model").onfocus = () => show(true);
$("model").onclick = () => show(true);
$("model").oninput = () => show();
$("model").onblur = () =>
  setTimeout(() => {
    if (!$("results").contains(document.activeElement)) hide();
  }, 140);
$("model").onkeydown = (e) => {
  const box = $("results");
  if (e.key === "Escape") {
    hide();
    return;
  }
  if (e.key === "Enter" && index >= 0) {
    e.preventDefault();
    box.children[index].click();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  if (box.hidden) show(true);
  const n = box.childElementCount;
  if (!n) return;
  index = (index + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
  [...box.children].forEach((b, i) =>
    b.classList.toggle("focused", i === index),
  );
  box.children[index].scrollIntoView({ block: "nearest" });
};
$("connection").oninput = (ev) => {
  if (confirmation) cancel();
  if (["base","protocol","mode","auth","exact"].includes(ev.target.id)) $("switchChat").hidden=true;
  $("test").classList.toggle("passed", false);
  dirty = true;
  clearSpeed();
  speedUI();
  $("test").disabled = true;
  $("use").hidden = true;
  $("current").textContent = tr("未保存");
  $("current").classList.add("draft");
  if (ev.target.id === "base" && $("key").value) {
    $("key").value = "";
  }
  if (
    [
      "base",
      "key",
      "modelsPath",
      "auth",
      "protocol",
      "mode",
      "fim",
      "exact",
    ].includes(ev.target.id)
  )
    cancel();
  if (
    ["base", "protocol", "auth"].includes(ev.target.id) &&
    id &&
    $("auth").value !== "无认证"
  ) {
    const reuse = canReuseKey();
    $("key").placeholder = reuse ? tr("留空沿用") : tr("输入 Key");
    const saved = profiles.find((p) => p.id === id);
    if (!reuse) hint(tr("请重新输入密钥"), !!saved && !sameOrigin(saved));
    else if (target() !== trustedTarget) hint(tr("地址已修改，保存后生效"));
  }
};
$("fast").onchange = sync;
$("mode").onchange = $("fim").onchange = () => {
  sync();
  queue();
};
$("protocol").onchange = () => {
  const t = $("protocol").value;
  $("mode").value = t === "chat" ? "fim" : "chat";
  $("fim").value = "standard";
  $("auth").value =
    t === "messages" ? "x-api-key" : t === "ollama" ? "无认证" : "Bearer";
  $("key").value = "";
  $("key").placeholder = tr("输入 Key");
  $("model").value = "";
  $("fastModel").value = "";
  $("exact").checked = false;
  $("modelsPath").value = "";
  if (t === "ollama") $("base").value = "http://127.0.0.1:11434";
  else if ($("base").value.startsWith("http://127.0.0.1:11434"))
    $("base").value = "";
  sync();
  queue();
};
// Presets never transfer credentials to another endpoint.
let preset;
const localHelp = () => tr("请启动 Ollama，检查 11434 端口，并用 ollama list 确认已安装模型。不会切换到远程。");
function previewGoal(kind) {
  const local = kind === "local",
    fast = kind === "fast";
  const note = local
    ? tr(
        "本机 Ollama · http://127.0.0.1:11434 · 无密钥。应用后查询本机模型，保存后可测试连接。",
      )
    : fast
      ? tr(
          "DeepSeek · /beta · deepseek-flash · FIM，自动单行。不支持 FIM 时可改用 Chat。",
        )
      : tr(
          "DeepSeek · /v1 · deepseek-flash · Chat，主模型处理多行和注释。跨文件需主动开启，最多发送两个同语言文件片段，共 1600 字符。",
        );
  $("plan").textContent = note;
  $("applyGoal").hidden = false;
  $("applyGoal").onclick = () => {
    const before = JSON.stringify(data());
    if (id || (dirty && before !== preset)) {
      $("plan").textContent = tr("请先保存当前输入，再新建连接。");
      return;
    }
    $("protocol").value = local ? "ollama" : "chat";
    $("protocol").dispatchEvent(new Event("input", { bubbles: true }));
    $("protocol").onchange();
    if (!local) {
      $("base").value = fast
        ? "https://api.deepseek.com/beta"
        : "https://api.deepseek.com/v1";
      $("modelsPath").value = "/models";
      $("model").value = "deepseek-flash";
    }
    $("mode").value = fast ? "fim" : "chat";
    $("fast").checked = fast;
    $("applyGoal").hidden = true;
    $("switchChat").hidden = !fast;
    $("connection").classList.toggle("simple", true);
    preset = JSON.stringify(data());
    sync();
    if (local) fetchList(true);
    $(local ? "model" : "key").focus();
  };
}
$("quickFast").onclick = () => previewGoal("fast");
$("quickSmart").onclick = () => previewGoal("smart");
$("quickLocal").onclick = () => previewGoal("local");
$("manual").onclick = () => {
  $("connection").classList.toggle("simple", false);
  $("applyGoal").hidden = $("switchChat").hidden = true;
  $("plan").textContent = tr("手动配置");
};
$("switchChat").onclick = () => {
  if ($("base").value !== "https://api.deepseek.com/beta") return;
  $("mode").value = "chat";
  $("base").value = "https://api.deepseek.com/v1";
  $("mode").dispatchEvent(new Event("input", { bubbles: true }));
  $("mode").onchange();
  $("plan").textContent = tr("Chat · 保留单行补全，保存时核对新地址。");
  $("switchChat").hidden = $("applyGoal").hidden = true;
};
$("clearHistory").onclick = () => post("clearHistory");
for (const button of $("starters").querySelectorAll("button")) {
  button.onclick = () => {
    $("connectionsTab").click();
    const d = button.dataset;
    const protocol = $("protocol");
    const unchanged = preset && JSON.stringify(data()) === preset;
    if (
      !unchanged && (dirty ||
      ($("key").value ||
        $("model").value ||
        $("modelsPath").value ||
        $("exact").checked ||
        ($("base").value && $("base").value !== "http://127.0.0.1:11434")))
    ) {
      hint(tr("已有输入，请在协议中切换"));
      protocol.focus();
      return;
    }
    $("manual").onclick();
    $("fast").checked = false;
    protocol.value = d.protocol;
    protocol.dispatchEvent(new Event("input", { bubbles: true }));
    protocol.dispatchEvent(new Event("change", { bubbles: true }));
    $("mode").value = d.mode || "chat";
    if (d.protocol !== "ollama") $("base").value = d.base || "";
    $("model").value = d.model || "";
    $("modelsPath").value = d.list || "";
    preset = JSON.stringify(data());
    sync();
    queue();
    $(d.protocol === "ollama" ? "model" : d.base ? "key" : "base").focus();
  };
}
$("auth").onchange = () => {
  $("key").value = "";
  sync();
  queue();
};
for (const k of ["base", "key", "modelsPath", "exact"]) $(k).onchange = queue;
$("key").onpaste = () => setTimeout(queue, 0);
$("base").onpaste = () => setTimeout(queue, 0);
$("fetch").onclick = () => fetchList(true);
$("connection").onsubmit = (e) => {
  e.preventDefault();
  cancel();
  post("save", data());
};
$("add").onclick = () => {
  $("connectionsTab").click();
  edit();
  $("name").focus();
};
$("use").onclick = () => post("switch");
$("remove").onclick = () => post("delete");
$("speed").onclick = () => {
  if (speedId) return post("stopSpeed");
  speedId = id;
  $("speedReport").textContent = tr("测速中 · 0 / 3");
  render();
  post("speed");
};
$("test").onclick = () => {
  $("test").classList.toggle("passed", false);
  testing = true;
  render();
  post("test");
  notice(tr("测试中…"));
};
$("forget").onclick = () => post("forget");
const prefs = [];
for (const name of ["prefs", "smartForm"]) {
  const fields = Array.from(
    $(name).querySelectorAll("input:not(#copilotLink),select,textarea"),
  );
  prefs.push(...fields);
  $(name).onsubmit = (e) => {
    e.preventDefault();
    post(
      "prefs",
      Object.fromEntries(
        fields.map((f) => [
          f.id,
          f.type === "checkbox"
            ? f.checked
            : f.type === "number" || f.id === "candidates"
              ? Number(f.value)
              : f.value,
        ]),
      ),
    );
  };
}
function costs() {
  $("extra").hidden = Number($("candidates").value) <= 1;
}
$("candidates").onchange = costs;
$("copilotLink").onchange = () => {
  $("copilotLink").disabled = true;
  post("copilotLink", $("copilotLink").checked);
};
function renderConflicts({ linked, found, status, others }) {
  $("copilotLink").checked = linked;
  $("copilotLink").disabled = !found && !linked;
  $("copilotStatus").textContent = status;
  $("otherProviders").hidden = !others.length;
  $("otherProviders").textContent = tr("其他补全扩展：") + others.join("、");
}
let initialized = false;
window.addEventListener("message", ({ data: m }) => {
  if (m.type === "confirmAddress") {
    if (m.seq !== seq) return;
    confirmation = m;
    const save = m.action === "save";
    hint("");
    $("addressDetail").textContent = save
      ? tr("确认信任以下地址？补全会发送光标附近的代码，可能产生费用。\n补全　") +
        m.url +
        tr("\n模型　") +
        m.modelsUrl
      : tr("确认向以下地址请求模型列表？\n") + m.modelsUrl;
    $("approveAddress").textContent = save ? tr("确认保存并启用") : tr("确认刷新");
    $("connectionActions").hidden = true;
    $("addressCheck").hidden = false;
    $("approveAddress").focus();
    return;
  }
  if (m.type === "speedResult") {
    if (!speedId || m.id !== speedId) return;
    const box = $("speedReport");
    if (m.done != null) {
      box.textContent = tr("测速中 · ") + m.done + " / 3";
      return;
    }
    speedId = "";
    box.replaceChildren();
    if (m.result) {
      m.result.rows.forEach((row, i) =>
        box.append(
          el(
            "div",
            i + 1 + " · " + timing(row) + (row.error ? " · " + row.error : ""),
          ),
        ),
      );
      box.append(el("p", m.result.advice));
    }
    render();
    return;
  }
  if (m.source === "speed") {
    clearSpeed();
    render();
  }
  if (m.type === "tested" || m.source === "test") {
    testing = false;
    if (effects && m.type === "tested" && m.testedId === id && !dirty)
      $("test").classList.add("passed");
    render();
  }
  if (m.type === "init" || m.type === "update") {
    effects = !!m.effects;
    document.body?.classList.toggle("motion", effects && !!m.motion);
    if (!effects) $("test").classList.toggle("passed", false);
    $("host").hidden = !m.host;
    $("host").textContent = m.host || "";
    if (m.conflicts) renderConflicts(m.conflicts);
    profiles = m.profiles;
    active = m.active;
    if (m.type === "init") {
      if (!initialized) {
        initialized = true;
        defaultPrompt = m.defaultPrompt || "";
        for (const f of prefs)
          f[f.type === "checkbox" ? "checked" : "value"] = m.prefs[f.id];
        if (!$("systemPrompt").value) $("systemPrompt").value = defaultPrompt;
        counter();
        costs();
      }
      edit(profiles.find((p) => p.id === active) || profiles[0]);
    } else render();
  } else if (m.type === "modelsTrusted" && m.seq === seq) {
    trustedTarget = target();
  } else if (m.type === "modelsDone" && m.seq === seq) {
    $("fetch").disabled = false;
    hint("");
  } else if (m.type === "models" && m.seq === seq) {
    ids = m.ids;
    $("modelChoices").replaceChildren(
      ...ids.slice(0, 500).map((value) => new Option(value, value)),
    );
    $("fetch").disabled = false;
    hint("");
    $("modelCount").textContent = "（" + ids.length + "）";
    if ($("protocol").value === "ollama" && !ids.length) hint(localHelp(), true);
    if ($("protocol").value === "ollama" && !id && !$("model").value && ids.length === 1)
      $("model").value = ids[0];
    if (document.activeElement === $("model")) show();
  } else if (m.type === "error" && m.source === "models") {
    if (m.seq !== seq) return;
    $("fetch").disabled = false;
    hint(m.text + ($("protocol").value === "ollama" ? " " + localHelp() : tr("，可手填 ID")), true);
  } else if (m.type === "notice" || m.type === "error")
    notice(m.text + (m.source === "test" && $("protocol").value === "ollama" ? " " + localHelp() : ""), m.type === "error");
});
new MutationObserver(() => render()).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style", "data-vscode-theme-id"],
});
if (typeof matchMedia === "function") {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change", () => post("systemMotion", motion.matches));
  post("systemMotion", motion.matches);
}
post("ready");
