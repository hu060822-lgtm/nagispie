import { DiscordSDK } from "@discord/embedded-app-sdk";
import "@fontsource/iansui/index.css";
import "@fontsource/huninn/index.css";
import "./style.css";

// ───────── 環境 ─────────
const CLIENT_ID = window.KB_CLIENT_ID || "";
const params = new URLSearchParams(location.search);
const IN_DISCORD = params.has("frame_id");
const MOCK = !IN_DISCORD && params.get("mock");          // 本機測試：?mock=玩家ID&guild=伺服器ID
const API = IN_DISCORD ? "/.proxy/api" : "/api";
const CDN = IN_DISCORD ? "/.proxy/cdn" : "https://cdn.discordapp.com";
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};
const ap = (el, ...kids) => { el.append(...kids.flat().filter((k) => k != null && k !== false)); return el; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const rich = (s) => esc(s)
  .replace(/&lt;a?:(\w+):(\d+)&gt;/g, (_, n, id) => `<img class="emo" alt="${n}" src="${CDN}/emojis/${id}.png?size=48">`)
  .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
  .replace(/^&gt; ?/gm, "").replace(/^-# ?/gm, "").replace(/^#{1,3} ?/gm, "")
  .replace(/\n/g, "<br>");
const cdn = (url) => (url || "").replace("https://cdn.discordapp.com", CDN);
const svg = (markup) => { const t = document.createElement("template"); t.innerHTML = markup.trim(); return t.content.firstChild; };
const TYPE = { A: { name: "行動", cls: "ta" }, T: { name: "陷阱", cls: "tt" }, C: { name: "反制", cls: "tc" } };
const NOTE = ["#fff0a3", "#ffd2dd", "#c9eedc", "#d3defe", "#ffdcbc", "#e4d8ff"];
const seed = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };
const tilt = (s, max = 2.4) => ((seed(s) % 1000) / 1000 * 2 - 1) * max;

// ───────── 狀態 ─────────
let me = null, pub = null, mine = null, ws = null, botOnline = false, clockSkew = 0;
let typeDraft = "", selected = null, lastPendingSig = "", lastPhase = "", targetFor = null, lastTopKey = "";
let guildId = MOCK ? (params.get("guild") || "1") : null, channelId = params.get("channel") || null;

// ───────── 開場：烤餅機預熱 ─────────
const boot = $("#boot");
const cells = [...document.querySelectorAll("#boot-waffle i")];
function bootStep(text, sub) {
  $("#boot-text").textContent = text;
  if (sub !== undefined) $("#boot-sub").innerHTML = sub;
}
let wakeStart = 0, wakeTimer = null;
function wakeTick() {
  const s = Math.floor((Date.now() - wakeStart) / 1000);
  const lit = Math.min(cells.length - 1, Math.floor(s / 6));
  cells.forEach((c, i) => c.classList.toggle("on", i <= lit));
  $("#boot-sub").innerHTML = s < 4 ? "接上烤餅機……" :
    `伺服器剛剛在睡午覺，第一次打開要等 <b>半分鐘到一分鐘</b>。<br>已經等了 ${s} 秒${s > 30 ? "，快好了" : "，可以先去倒杯水"}`;
}
async function waitServer(url = `${API}/health`, label = "烤餅機預熱中") {
  wakeStart = Date.now();
  clearInterval(wakeTimer);
  wakeTimer = setInterval(wakeTick, 400);
  bootStep(label);
  for (;;) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      clearTimeout(t);
      if (r.ok) { clearInterval(wakeTimer); cells.forEach((c) => c.classList.add("on")); return true; }
    } catch (e) { /* 還在睡 */ }
    await new Promise((r) => setTimeout(r, 2000));
    if (Date.now() - wakeStart > 180000) {
      clearInterval(wakeTimer);
      bootStep("烤餅機沒反應", "等了三分鐘還叫不醒。關掉這個視窗，再從牌桌按一次「遊戲畫面」。");
      throw new Error("server timeout");
    }
  }
}

// 遊戲廳裡的其他遊戲：網址對應在 Discord 後台（/bs、/xy）
const GAMES = {
  kb: { name: "吸爆烤餅", line: "手牌剛好十張，撐過一輪就贏", who: "2 到 6 人", tilt: -2 },
  bs: { name: "瞎掰王", line: "冷門名詞，大家編假解釋騙人", who: "3 人以上", tilt: 1.5, path: "/bs", health: "/healthz" },
  xy: { name: "心有靈排", line: "照真心排名，猜中朋友的腦袋", who: "2 到 10 人", tilt: -1, path: "/xy", health: "/healthz" },
};
const gameUrl = (g) => (IN_DISCORD ? `/.proxy${GAMES[g].path}` : (params.get(g) || `/${g}-missing`));
let user = { id: MOCK || "", name: params.get("name") || (MOCK ? `測試${MOCK}` : "") };
function warmOthers() {      // 一打開就順便叫醒另外兩個遊戲的伺服器，選到時就不用等那麼久
  for (const g of ["bs", "xy"]) fetch(gameUrl(g) + GAMES[g].health, { cache: "no-store" }).catch(() => {});
}

async function login() {
  warmOthers();
  if (MOCK) { await waitServer(); return { token: null }; }
  const sdk = new DiscordSDK(CLIENT_ID);
  bootStep("連上 Discord");
  await sdk.ready();
  guildId = sdk.guildId; channelId = sdk.channelId;
  const awake = waitServer();
  const { code } = await sdk.commands.authorize({ client_id: CLIENT_ID, response_type: "code", state: "", prompt: "none", scope: ["identify"] });
  await awake;
  bootStep("確認你是誰");
  const r = await fetch(`${API}/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  const { access_token } = await r.json();
  const auth = await sdk.commands.authenticate({ access_token });
  user = { id: auth.user.id, name: auth.user.global_name || auth.user.username };
  return { token: access_token };
}

// ───────── 連線 ─────────
function connect(token) {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${API}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, mock: MOCK || undefined, guild: guildId, channel: channelId }));
  ws.onmessage = (ev) => onMsg(JSON.parse(ev.data));
  ws.onclose = () => { setConn(false); setTimeout(() => connect(token), 2500); };
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function act(a, extra = {}) { send({ type: "act", act: a, ...extra }); }
function setConn(ok) {
  const d = $("#conn");
  d.className = ok ? "conn on" : "conn off";
  d.textContent = ok ? "小凪在線" : "小凪離線";
}
function onMsg(m) {
  if (m.type === "welcome") { me = m.uid; botOnline = m.bot; setConn(m.bot); if (document.body.dataset.phase !== "pick" || kbStarted) render(); }
  else if (m.type === "status") {
    botOnline = m.bot; setConn(m.bot);
    if (document.body.dataset.phase !== "pick" && !$("#game-frame")) render();
    if (m.bot) toast("小凪連上了");
  }
  else if (m.type === "state") {
    pub = m.public; mine = m.me;
    if (pub && pub.now) clockSkew = pub.now * 1000 - Date.now();
    if (document.body.dataset.phase !== "pick" && !$("#game-frame")) render();
  }
  else if (m.type === "toast") toast(m.text, m.bad);
  else if (m.type === "error") bootStep("登入失敗", esc(m.text));
}

// ───────── 小零件 ─────────
function toast(text, bad = false) {
  const t = h("div", { class: "toast" + (bad ? " bad" : ""), html: rich(text), style: `--r:${tilt(text, 1.5)}deg` });
  $("#toasts").append(t);
  setTimeout(() => t.classList.add("out"), 3200);
  setTimeout(() => t.remove(), 3800);
}
const now = () => (Date.now() + clockSkew) / 1000;
const pName = (id) => (pub?.players || []).find((p) => p.id === String(id))?.name || "某人";
function face(p, cls = "") {
  return p.avatar ? h("img", { class: "face " + cls, src: cdn(p.avatar), alt: "" }) : h("span", { class: "face blank " + cls }, (p.name || "?").slice(0, 1));
}
// 2×5 的烤餅格子：手牌幾張就填幾格，滿 10 格就是烤好了
function waffle(n, cls = "") {
  const w = h("div", { class: "waffle " + cls + (n === 10 ? " done" : ""), title: `${n} 張` });
  for (let i = 0; i < 10; i++) w.append(h("i", { class: i < n ? "on" : "" }));
  return w;
}
// 手畫的圈（每個人的圈都歪得不一樣）
function scribble(id) {
  const s = seed(id), j = (k) => ((s >> k) % 7) - 3;
  return svg(`<svg class="scribble" viewBox="0 0 200 120" preserveAspectRatio="none" aria-hidden="true">
    <path d="M${18 + j(1)},${62 + j(2)} C${14 + j(3)},${20 + j(4)} ${98 + j(5)},${6 + j(6)} ${170 + j(7)},${20 + j(8)}
             C${198 + j(9)},${30 + j(10)} ${196 + j(11)},${96 + j(12)} ${120 + j(13)},${110 + j(14)}
             C${52 + j(15)},${118 + j(16)} ${6 + j(17)},${98 + j(18)} ${24 + j(19)},${50 + j(20)}
             C${34 + j(21)},${28 + j(22)} ${70 + j(23)},${14 + j(24)} ${96 + j(25)},${12 + j(26)}"/></svg>`);
}
function cardEl(c, opts = {}) {
  const t = TYPE[c.t] || TYPE.A;
  return h("button", { class: `card ${t.cls} ${opts.cls || ""}`, type: "button", style: opts.style || "",
                       title: `${c.n}：${c.s}${c.f ? "（" + c.f + "）" : ""}`, onclick: opts.onclick, disabled: opts.disabled },
    h("span", { class: "card-band" }, t.name),
    h("span", { class: "card-emo" }, c.e),
    h("span", { class: "card-name" }, c.n),
    h("span", { class: "card-desc" }, c.s));
}
function fuse(deadline, total) {
  const wrap = h("div", { class: "fuse" }, h("span", { class: "fuse-line" }), h("b", { class: "fuse-num" }));
  const line = wrap.firstChild, num = wrap.lastChild;
  const upd = () => {
    const left = Math.max(0, deadline - now());
    line.style.transform = `scaleX(${Math.min(1, left / total)})`;
    num.textContent = Math.ceil(left);
    wrap.classList.toggle("hurry", left < 3.5);
    if (left > 0 && document.body.contains(wrap)) requestAnimationFrame(upd);
  };
  requestAnimationFrame(upd);
  return wrap;
}
function crumbs() {             // 贏的時候灑糖粉
  const box = $("#fx");
  for (let i = 0; i < 70; i++) {
    const p = h("i", { class: "crumb", style: `left:${Math.random() * 100}vw;animation-delay:${Math.random() * .9}s;--x:${(Math.random() - .5) * 120}px;--s:${.5 + Math.random()}` });
    box.append(p);
    setTimeout(() => p.remove(), 4200);
  }
}

// ───────── 畫面 ─────────
function render() {
  const root = $("#app");
  root.innerHTML = "";
  document.body.dataset.phase = pub ? pub.phase : "empty";
  if (!pub) return renderEmpty(root);
  const ph = pub.phase;
  if (ph !== lastPhase) { if (ph === "over" && pub.winner) crumbs(); lastPhase = ph; }
  document.body.dataset.phase = ph;

  ap(root, h("header", { class: "mast" },
    h("button", { class: "stamp back-inline", onclick: renderPicker }, "回遊戲廳"),
    h("h1", { class: "title" }, "吸爆烤餅"),
    ph === "lobby" ? h("p", { class: "mast-note" }, "手牌剛好十張，撐過一輪就贏")
      : h("p", { class: "mast-note" },
        h("span", { class: "order-no" }, `第 ${pub.turnNo} 輪`),
        `牌堆剩 ${pub.deck} 張，棄牌 ${pub.discard} 張，`, pub.dir === 1 ? "順時針" : "逆時針")));

  const seats = h("section", { class: "seats", "aria-label": "玩家" });
  pub.players.forEach((p, i) => seats.append(seat(p, i)));
  root.append(seats);

  ap(root, h("div", { class: "middle" },
    h("section", { class: "plate-zone" }, renderCenter()),
    receipt()));

  if (pub.traps?.length && ph !== "lobby" && ph !== "over") {
    ap(root, h("section", { class: "traps" }, h("span", { class: "traps-head" }, "桌上蓋著："),
      ...pub.traps.map((t) => h("span", { class: "trap", style: `--r:${tilt(t.owner + t.when, 3)}deg` }, `${pName(t.owner)} 的陷阱，${t.when}時翻開`))));
  }
  const hz = renderHand();
  if (hz) root.append(hz);
}

function seat(p, i) {
  const isMe = p.id === me;
  const bombed = pub.mini?.kind === "bomb" && pub.mini.holder === p.id;
  const marks = [];
  if (p.declared) marks.push(h("span", { class: "mark gold" }, "十張了！"));
  if (p.shield) marks.push(h("span", { class: "mark" }, "被保護"));
  if (p.skip) marks.push(h("span", { class: "mark" }, p.skip > 1 ? `跳過 ${p.skip} 回` : "下回跳過"));
  if (p.traps) marks.push(h("span", { class: "mark" }, `蓋了 ${p.traps} 張`));
  const note = h("article", {
    class: `note ${p.turn ? "turn" : ""} ${isMe ? "me" : ""} ${pub.winner === p.id ? "winner" : ""} ${bombed ? "bombed" : ""}`,
    style: `--r:${tilt(p.id)}deg;--bg:${NOTE[i % NOTE.length]}`,
  },
    h("span", { class: "tape" }),
    h("div", { class: "note-top" }, face(p), h("span", { class: "note-name" }, p.name), isMe ? h("span", { class: "me-tag" }, "你") : null),
    h("div", { class: "note-count" }, h("b", {}, p.count), h("span", {}, "張")),
    waffle(p.count),
    marks.length ? h("div", { class: "marks" }, marks) : null,
    bombed ? h("span", { class: "note-bomb" }, "💣") : null);
  if (p.turn) note.append(scribble(p.id));
  return note;
}

function receipt() {
  const lines = (pub.log || []).slice().reverse();
  return h("aside", { class: "receipt", "aria-label": "紀錄" },
    h("div", { class: "receipt-head" }, "本桌明細"),
    ...lines.map((x, i) => h("p", { class: "receipt-line" + (i === 0 ? " latest" : ""), html: rich(x) })),
    lines.length ? null : h("p", { class: "receipt-line" }, "還沒開始"));
}

function renderEmpty(root) {
  ap(root, h("button", { class: "stamp back-inline", onclick: renderPicker }, "回遊戲廳"), h("div", { class: "empty" },
    waffle(botOnline ? 10 : 3, "big"),
    h("h2", {}, botOnline ? "這裡還沒有牌桌" : "在等小凪"),
    h("p", {}, botOnline ? "開一桌，叫大家進來這個畫面一起玩。"
                         : "小凪還沒連上遊戲伺服器。等很久的話，請在 Discord 打 /吸爆烤餅，再按牌桌上的「遊戲畫面」。"),
    botOnline ? h("button", { class: "stamp ink", onclick: () => act("new") }, "開一桌") : null));
}

function plate(...kids) { return h("div", { class: "plate" }, h("div", { class: "plate-in" }, ...kids)); }

function renderCenter() {
  const ph = pub.phase, box = h("div", { class: "center" });
  const amIn = pub.players.some((p) => p.id === me);
  if (ph === "lobby") {
    return ap(box, plate(waffle(pub.players.length * 2 > 10 ? 10 : pub.players.length * 2, "big")),
      h("p", { class: "hand-line" }, `上桌 ${pub.players.length} 人，最多 6 人`),
      h("div", { class: "row" },
        amIn ? h("button", { class: "stamp", onclick: () => act("leave") }, "下桌")
             : h("button", { class: "stamp ink", onclick: () => act("join") }, "我要上桌"),
        amIn && pub.host === me ? h("button", { class: "stamp go", onclick: () => act("start"), disabled: pub.players.length < 2 },
          pub.players.length < 2 ? "再等一個人" : "開始") : null),
      h("details", { class: "rules" }, h("summary", {}, "怎麼玩"), h("div", { html: rich(pub.rules || "") })));
  }
  if (ph === "over") {
    const w = pub.players.find((p) => p.id === pub.winner);
    return ap(box,
      plate(w ? face(w, "big") : waffle(0, "big"), h("span", { class: "stamp-mark" }, pub.winner ? "吸爆！" : "散會")),
      h("p", { class: "hand-line big" }, w ? `${w.name} 吸爆烤餅成功` : (pub.endNote || "牌局提前結束")),
      h("ol", { class: "rank" }, ...(pub.ranking || []).map((r) => h("li", {}, h("b", {}, r.name), `${r.count} 張，出了 ${r.plays} 張牌`))),
      h("button", { class: "stamp ink", onclick: () => act("again") }, "同一批人再來一局"));
  }
  if (ph === "pending") {
    const pd = pub.pending;
    const sig = JSON.stringify([pd.kind, pd.actor, pd.card?.k, pd.chain.length]);
    const fresh = sig !== lastPendingSig; lastPendingSig = sig;
    if (pd.kind === "win") {
      ap(box, plate(waffle(10, "big")), h("p", { class: "hand-line big" }, `${pName(pd.actor)} 撐住十張了`),
        h("p", { class: "sub" }, "手上有「擋勝利」的人，現在不出手他就贏了。"));
    } else {
      ap(box, h("p", { class: "who" }, h("b", {}, pName(pd.actor)), pd.target ? ` 對 ${pName(pd.target)} 出牌` : " 出牌"),
        plate(cardEl(pd.card, { cls: "on-plate " + (fresh && !pd.chain.length ? "slap" : ""), style: `--r:${tilt(pd.card.k, 6)}deg` }),
          ...pd.chain.map((x, i) => cardEl(x.card, { cls: "on-plate counter-card " + (fresh && i === pd.chain.length - 1 ? "slap" : ""),
                                                      style: `--r:${tilt(x.card.k + i, 10)}deg;--dx:${18 + i * 14}px;--dy:${-10 - i * 8}px` }))));
      if (pd.chain.length) {
        ap(box, h("p", { class: "chain" }, pd.chain.map((x, i) => h("span", {}, `${i ? "又被 " : "被 "}${pName(x.by)} 用「${x.card.n}」擋`))));
      }
    }
    return ap(box, h("p", { class: "sub" }, "要反制的人，看下面手牌裡亮起來的那張"), fuse(pub.deadline, 10));
  }
  if (ph === "mini") return renderMini(box);
  const cur = pub.players.find((p) => p.turn);
  const top = pub.discardTop;
  const fresh = top && top.k !== lastTopKey; if (top) lastTopKey = top.k;
  ap(box, plate(top ? cardEl(top, { cls: "on-plate " + (fresh ? "slap" : ""), style: `--r:${tilt(top.k, 6)}deg` }) : waffle(0, "big")));
  if (pub.last) ap(box, h("p", { class: "last", html: rich((pub.last.head || "") + (pub.last.body ? "\n" + pub.last.body : "")) }));
  ap(box, h("p", { class: "hand-line big " + (cur?.id === me ? "mine" : "") }, cur?.id === me ? "輪到你了" : `輪到 ${cur?.name || "……"}`));
  if (ph === "show") ap(box, h("p", { class: "sub" }, "看一下發生什麼事，馬上換下一位"));
  return box;
}

function renderMini(box) {
  const mn = pub.mini, m = mine || {};
  const titles = { rps: "猜拳", chair: "搶椅子", type: "搶答", bomb: "傳炸彈", bet: "押大小", vote: "全桌投票" };
  ap(box, h("p", { class: "hand-line big" }, titles[mn.kind] || "小遊戲"), h("p", { class: "sub", html: rich(mn.desc || "") }));
  const row = h("div", { class: "row" });
  if (mn.kind === "rps" && m.canRps) for (const [n, e] of [["剪", "✌️"], ["石", "✊"], ["布", "🖐️"]]) row.append(h("button", { class: "stamp big", onclick: () => act("rps", { key: n }) }, `${e} ${n}`));
  if (mn.kind === "chair" && m.canGrab) row.append(h("button", { class: "stamp big hot", onclick: () => act("grab") }, "搶！"));
  if (mn.kind === "bomb") {
    ap(box, plate(h("span", { class: "bomb" }, "💣")), h("p", { class: "sub" }, `在 ${pName(mn.holder)} 手上，已經傳了 ${mn.passes} 次`));
    if (m.canPass) row.append(h("button", { class: "stamp big hot", onclick: () => act("pass") }, "丟給下一個"));
  }
  if (mn.kind === "bet" && m.canBet) row.append(h("button", { class: "stamp big", onclick: () => act("bet", { key: "小" }) }, "押小（1 到 14）"),
    h("button", { class: "stamp big", onclick: () => act("bet", { key: "大" }) }, "押大（15 到 28）"));
  if (mn.kind === "vote" && m.canVote) for (const p of pub.players.filter((p) => p.id !== me)) row.append(h("button", { class: "stamp who-pick", onclick: () => act("vote", { target: p.id }) }, face(p, "sm"), p.name));
  ap(box, row);
  if (mn.kind === "type" && m.canType) {
    const inp = h("input", { class: "type-in", placeholder: `打「${mn.word}」`, "aria-label": "搶答" });
    inp.value = typeDraft;
    inp.addEventListener("input", () => { typeDraft = inp.value; });
    const go = () => { if (inp.value.trim()) { act("say", { text: inp.value }); inp.value = ""; typeDraft = ""; } };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    ap(box, h("div", { class: "row" }, inp, h("button", { class: "stamp ink", onclick: go }, "送出")));
    setTimeout(() => inp.focus(), 30);
  }
  if (mn.deadline) ap(box, fuse(mn.deadline, mn.total || 20));
  return box;
}

function renderHand() {
  const wrap = h("section", { class: "hand-zone", "aria-label": "你的手牌" });
  if (pub.phase === "lobby" || pub.phase === "over") return null;
  if (!mine) return ap(wrap, h("p", { class: "sub center-text" }, "你在旁邊看，這局沒有你的牌"));
  const cards = mine.cards || [];
  const playable = new Set(mine.playable || []), counter = new Set(mine.counterable || []);
  ap(wrap, h("div", { class: "hand-head" },
    h("p", { class: "hand-title" }, `你的手牌，${cards.length} 張`, cards.length === 10 ? h("span", { class: "mark gold" }, "剛好十張") : null),
    mine.canDraw ? h("button", { class: "stamp ink", onclick: () => { selected = null; act("draw"); } }, "抽一張，結束回合") : null));
  const n = cards.length, fan = h("div", { class: "fan" });
  cards.forEach((c, i) => {
    const can = playable.has(c.k) || counter.has(c.k);
    const r = n > 1 ? (i - (n - 1) / 2) * Math.min(4, 26 / n) : 0;
    fan.append(cardEl(c, {
      cls: `${can ? "can" : "dim"} ${counter.has(c.k) ? "counter" : ""} ${selected === c.k ? "sel" : ""}`,
      style: `--r:${r}deg;--y:${Math.abs(r) * 1.4}px`,
      onclick: () => { selected = selected === c.k ? null : c.k; targetFor = null; render(); },
    }));
  });
  if (!n) fan.append(h("p", { class: "sub" }, "手上沒牌了"));
  wrap.append(fan);
  if (mine.myTraps?.length) ap(wrap, h("p", { class: "sub" }, "你蓋在桌上的：" + mine.myTraps.map((t) => `${t.e}${t.n}`).join("、")));
  const c = cards.find((x) => x.k === selected);
  if (c) {
    const isCounter = counter.has(c.k), isPlay = playable.has(c.k);
    const bar = h("div", { class: "slip" },
      h("div", { class: "slip-text" }, h("b", {}, `${c.e} ${c.n}`), h("span", {}, c.s), c.f ? h("i", {}, c.f) : null));
    const acts = h("div", { class: "row" });
    if (isCounter) acts.append(h("button", { class: "stamp go", onclick: () => { act("counter", { key: c.k }); selected = null; } }, "反制！"));
    else if (isPlay && c.t === "T") acts.append(h("button", { class: "stamp hot", onclick: () => { act("play", { key: c.k }); selected = null; } }, "蓋在桌上"));
    else if (isPlay && c.tgt) {
      if (targetFor === c.k) {
        acts.append(h("span", { class: "sub" }, "對誰？"));
        for (const p of pub.players.filter((p) => p.id !== me)) acts.append(h("button", { class: "stamp who-pick", onclick: () => { act("play", { key: c.k, target: p.id }); selected = null; targetFor = null; } }, face(p, "sm"), `${p.name}（${p.count}）`));
      } else acts.append(h("button", { class: "stamp ink", onclick: () => { targetFor = c.k; render(); } }, "選一個人"));
    } else if (isPlay) acts.append(h("button", { class: "stamp ink", onclick: () => { act("play", { key: c.k }); selected = null; } }, "打出去"));
    else acts.append(h("span", { class: "sub" }, mine.why?.[c.k] || "現在還不能打這張"));
    wrap.append(ap(bar, acts));
  }
  return wrap;
}

// ───────── 遊戲廳 ─────────
let authToken = null, kbStarted = false;
function renderPicker() {
  document.body.dataset.phase = "pick";
  const root = $("#app");
  root.innerHTML = "";
  ap(root, h("header", { class: "mast" }, h("h1", { class: "title" }, "小凪遊戲廳"),
    h("p", { class: "mast-note" }, "這個頻道的人選同一個遊戲，就會進同一桌")));
  const list = h("section", { class: "menu-board", "aria-label": "選遊戲" });
  for (const [k, g] of Object.entries(GAMES)) {
    list.append(h("button", { class: `menu-item mi-${k}`, style: `--r:${g.tilt}deg`, onclick: () => pickGame(k) },
      h("span", { class: "mi-name" }, g.name),
      h("span", { class: "mi-line" }, g.line),
      h("span", { class: "mi-who" }, g.who)));
  }
  root.append(list);
  ap(root, h("p", { class: "sub center-text" }, "瞎掰王和心有靈排放在別台伺服器，第一次打開一樣要等它醒來。"));
}
async function pickGame(k) {
  if (k === "kb") {
    $("#game-frame")?.remove();
    if (!kbStarted) { kbStarted = true; connect(authToken); }
    else render();
    return;
  }
  boot.classList.remove("gone");
  const ok = await waitServer(gameUrl(k) + GAMES[k].health, `${GAMES[k].name}的伺服器預熱中`).catch(() => false);
  if (!ok) return;
  const q = new URLSearchParams({ dc: channelId || guildId || "0", name: user.name || "", uid: user.id || "" });
  $("#game-frame")?.remove();
  const frame = h("div", { id: "game-frame" },
    h("iframe", { src: `${gameUrl(k)}/?${q}`, title: GAMES[k].name, allow: "clipboard-write; autoplay" }),
    h("button", { class: "stamp back", onclick: () => { frame.remove(); renderPicker(); } }, "回遊戲廳"));
  document.body.append(frame);
  boot.classList.add("gone");
}

// ───────── 開始 ─────────
(async () => {
  try {
    const { token } = await login();
    authToken = token;
    boot.classList.add("gone");
    const want = params.get("game");
    if (want && GAMES[want]) pickGame(want); else renderPicker();
  } catch (e) {
    console.error(e);
    if (!$("#boot-text").textContent.includes("沒反應")) bootStep("出了點問題", esc(e.message || e));
  }
})();
setInterval(() => send({ type: "ping" }), 20000);
