import { DiscordSDK } from "@discord/embedded-app-sdk";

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
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// Discord 文字 → 安全的 HTML（自訂表情、粗體、引用）
const rich = (s) => esc(s)
  .replace(/&lt;a?:(\w+):(\d+)&gt;/g, (_, n, id) => `<img class="emo" alt="${n}" src="${CDN}/emojis/${id}.png?size=48">`)
  .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
  .replace(/^&gt; ?/gm, "")
  .replace(/^-# ?/gm, "")
  .replace(/^#{1,3} ?/gm, "")
  .replace(/\n/g, "<br>");
const ap = (el, ...kids) => { el.append(...kids.flat().filter((k) => k != null && k !== false)); return el; };
const cdn = (url) => (url || "").replace("https://cdn.discordapp.com", CDN);
const TYPE = { A: { name: "行動", cls: "ta" }, T: { name: "陷阱", cls: "tt" }, C: { name: "反制", cls: "tc" } };

// ───────── 狀態 ─────────
let me = null, pub = null, mine = null, ws = null, botOnline = false, clockSkew = 0;
let typeDraft = "", selected = null, lastPendingSig = "", lastDiscard = "", lastPhase = "", targetFor = null;
let guildId = MOCK ? (params.get("guild") || "1") : null, channelId = params.get("channel") || null;

// ───────── 載入畫面 ─────────
const boot = $("#boot");
function bootStep(text, sub = "") {
  $("#boot-text").textContent = text;
  $("#boot-sub").innerHTML = sub;
}
let wakeStart = 0, wakeTimer = null;
function wakeTick() {
  const s = Math.floor((Date.now() - wakeStart) / 1000);
  const pct = Math.min(96, (s / 60) * 100);
  $("#boot-bar").style.width = pct + "%";
  $("#boot-sub").innerHTML = s < 4 ? "連線中……" :
    `免費主機剛剛在睡覺，第一次打開要等 <b>30～60 秒</b> 才會醒來<br>已經等了 ${s} 秒${s > 25 ? "，快好了 🧇" : "，可以先去倒杯水 🧋"}`;
}
async function waitServer() {
  wakeStart = Date.now();
  wakeTimer = setInterval(wakeTick, 500);
  bootStep("正在叫醒遊戲伺服器");
  for (;;) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(`${API}/health`, { signal: ctl.signal, cache: "no-store" });
      clearTimeout(t);
      if (r.ok) { const j = await r.json(); clearInterval(wakeTimer); $("#boot-bar").style.width = "100%"; return j; }
    } catch (e) { /* 還在睡 */ }
    await new Promise((r) => setTimeout(r, 2000));
    if (Date.now() - wakeStart > 180000) {
      clearInterval(wakeTimer);
      bootStep("伺服器叫不醒 😵", "等了 3 分鐘還沒反應，請關掉 Activity 再開一次。");
      throw new Error("server timeout");
    }
  }
}

async function login() {
  if (MOCK) { await waitServer(); return { token: null }; }
  const sdk = new DiscordSDK(CLIENT_ID);
  bootStep("連線到 Discord");
  await sdk.ready();
  guildId = sdk.guildId; channelId = sdk.channelId;
  const awake = waitServer();                      // 同時叫醒伺服器
  const { code } = await sdk.commands.authorize({ client_id: CLIENT_ID, response_type: "code", state: "", prompt: "none", scope: ["identify"] });
  await awake;
  bootStep("登入中");
  const r = await fetch(`${API}/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  const { access_token } = await r.json();
  await sdk.commands.authenticate({ access_token });
  return { token: access_token };
}

// ───────── 連線 ─────────
function connect(token) {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${API}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, mock: MOCK || undefined, guild: guildId, channel: channelId }));
  ws.onmessage = (ev) => onMsg(JSON.parse(ev.data));
  ws.onclose = () => { setConn(false, "斷線了，重新連線中……"); setTimeout(() => connect(token), 2500); };
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function act(a, extra = {}) { send({ type: "act", act: a, ...extra }); }

function setConn(ok, text) {
  const dot = $("#conn");
  dot.className = ok ? "conn on" : "conn off";
  dot.title = text || (ok ? "小凪在線上" : "小凪還沒連上");
}

function onMsg(m) {
  if (m.type === "welcome") { me = m.uid; botOnline = m.bot; boot.classList.add("gone"); setConn(m.bot); render(); }
  else if (m.type === "status") { botOnline = m.bot; setConn(m.bot); render(); if (m.bot) toast("小凪連上了 ✨"); }
  else if (m.type === "state") {
    pub = m.public; mine = m.me;
    if (pub && pub.now) clockSkew = pub.now * 1000 - Date.now();
    render();
  }
  else if (m.type === "toast") toast(m.text, m.bad);
  else if (m.type === "error") bootStep("出錯了", esc(m.text));
}

// ───────── 小工具 ─────────
function toast(text, bad = false) {
  const t = h("div", { class: "toast" + (bad ? " bad" : ""), html: rich(text) });
  $("#toasts").append(t);
  setTimeout(() => t.classList.add("out"), 3200);
  setTimeout(() => t.remove(), 3800);
}
const now = () => (Date.now() + clockSkew) / 1000;
const pName = (id) => (pub?.players || []).find((p) => p.id === String(id))?.name || "某人";
function avatar(p, size = "") {
  return p.avatar ? h("img", { class: "av " + size, src: cdn(p.avatar), alt: "" }) : h("div", { class: "av ph " + size }, (p.name || "?").slice(0, 1));
}
function cardEl(c, opts = {}) {
  const t = TYPE[c.t] || TYPE.A;
  return h("div", { class: `card ${t.cls} ${opts.cls || ""}`, title: `${c.n}\n${c.s}${c.f ? "\n「" + c.f + "」" : ""}`, onclick: opts.onclick },
    h("div", { class: "card-type" }, t.name),
    h("div", { class: "card-emo" }, c.e),
    h("div", { class: "card-name" }, c.n),
    h("div", { class: "card-desc" }, c.s));
}
function timerBar(deadline, total) {
  const bar = h("div", { class: "timer" }, h("div", { class: "timer-fill" }));
  const fill = bar.firstChild;
  const upd = () => {
    const left = Math.max(0, deadline - now());
    fill.style.width = Math.min(100, (left / total) * 100) + "%";
    fill.dataset.s = Math.ceil(left);
    bar.dataset.s = Math.ceil(left) + " 秒";
    if (left > 0 && document.body.contains(bar)) requestAnimationFrame(upd);
  };
  requestAnimationFrame(upd);
  return bar;
}
function confetti() {
  const box = $("#fx");
  for (let i = 0; i < 90; i++) {
    const p = h("i", { class: "conf" });
    p.style.left = Math.random() * 100 + "vw";
    p.style.background = ["#f5b335", "#e67e22", "#58d68d", "#5dade2", "#f1948a", "#fff"][i % 6];
    p.style.animationDelay = Math.random() * 0.8 + "s";
    p.style.transform = `rotate(${Math.random() * 360}deg)`;
    ap(box, p);
    setTimeout(() => p.remove(), 4000);
  }
}

// ───────── 畫面 ─────────
function render() {
  const root = $("#app");
  root.innerHTML = "";
  if (!pub) {
    ap(root, h("div", { class: "empty" },
      h("div", { class: "big" }, "🧇"),
      h("h2", {}, botOnline ? "這個伺服器現在沒有牌桌" : "等小凪連線中……"),
      h("p", {}, botOnline ? "開一桌，大家在這個畫面一起玩：" : "小凪還沒連上遊戲伺服器。如果等很久，請在 Discord 打 /吸爆烤餅，按牌桌上的「🎮 遊戲畫面」。"),
      botOnline ? h("button", { class: "btn primary", onclick: () => act("new") }, "🧇 開一桌") : null));
    return;
  }
  const ph = pub.phase;
  if (ph !== lastPhase) { if (ph === "over" && pub.winner) confetti(); lastPhase = ph; }

  // 上方：牌堆資訊
  ap(root, h("header", { class: "top" },
    h("div", { class: "logo" }, "🧇 吸爆烤餅"),
    ph !== "lobby" ? h("div", { class: "chips" },
      h("span", { class: "chip" }, `📚 牌堆 ${pub.deck}`),
      h("span", { class: "chip" }, `🗑️ 棄牌 ${pub.discard}`),
      h("span", { class: "chip" }, pub.dir === 1 ? "↻ 順時針" : "↺ 逆時針"),
      h("span", { class: "chip" }, `第 ${pub.turnNo} 回合`)) : h("div", { class: "chips" }, h("span", { class: "chip" }, "300 張卡，每張都不一樣")),
  ));

  // 玩家
  const seats = h("section", { class: "seats" });
  for (const p of pub.players) {
    const isMe = p.id === me;
    const tags = [];
    if (p.shield) tags.push(h("span", { class: "tag", title: "被保護中" }, "👀"));
    if (p.skip) tags.push(h("span", { class: "tag", title: `跳過 ${p.skip} 回合` }, `⏭️${p.skip > 1 ? p.skip : ""}`));
    if (p.declared) tags.push(h("span", { class: "tag hot", title: "剛好 10 張，撐過一輪就贏" }, "🧇 10！"));
    if (p.traps) tags.push(h("span", { class: "tag", title: "蓋在桌上的陷阱" }, `🂠×${p.traps}`));
    if (pub.mini?.kind === "bomb" && pub.mini.holder === p.id) tags.push(h("span", { class: "tag bomb" }, "💣"));
    const meter = h("div", { class: "meter" });
    for (let i = 1; i <= 10; i++) meter.append(h("i", { class: i <= p.count ? (p.count === 10 ? "on gold" : "on") : "" }));
    if (p.count > 10) meter.append(h("b", { class: "over" }, `+${p.count - 10}`));
    ap(seats, h("div", { class: `seat ${p.turn ? "turn" : ""} ${isMe ? "me" : ""} ${pub.winner === p.id ? "winner" : ""} ${pub.mini?.kind === "bomb" && pub.mini.holder === p.id ? "shake" : ""}` },
      avatar(p),
      h("div", { class: "seat-info" },
        h("div", { class: "seat-name" }, p.name + (isMe ? "（你）" : "")),
        h("div", { class: "seat-count" }, h("b", {}, p.count), " 張"),
        meter),
      h("div", { class: "tags" }, tags)));
  }
  ap(root, seats);

  // 中央
  const stage = h("section", { class: "stage" });
  stage.append(renderCenter());
  const log = h("aside", { class: "log" }, h("div", { class: "log-title" }, "📜 紀錄"),
    ...(pub.log || []).slice().reverse().map((x, i) => h("div", { class: "log-line" + (i === 0 ? " new" : ""), html: rich(x) })));
  ap(root, h("div", { class: "mid" }, stage, log));

  // 陷阱
  if (pub.traps?.length && ph !== "lobby" && ph !== "over") {
    ap(root, h("section", { class: "traps" }, ...pub.traps.map((t) =>
      h("div", { class: "trap" }, h("span", { class: "trap-back" }, "🂠"), `${pName(t.owner)} 的陷阱 · ${t.when}時觸發`))));
  }

  // 我的手牌
  ap(root, renderHand());
}

function renderCenter() {
  const ph = pub.phase, box = h("div", { class: "center" });
  const amIn = pub.players.some((p) => p.id === me);
  if (ph === "lobby") {
    ap(box, h("h2", {}, "手牌剛好 10 張，撐過一輪就贏"),
      h("p", { class: "muted" }, `上桌 ${pub.players.length}/6 人，開桌的人按「開始」`),
      h("div", { class: "row" },
        amIn ? h("button", { class: "btn", onclick: () => act("leave") }, "🚪 離開") : h("button", { class: "btn primary", onclick: () => act("join") }, "🙋 加入"),
        amIn && pub.host === me ? h("button", { class: "btn go", onclick: () => act("start"), disabled: pub.players.length < 2 }, "▶️ 開始") : null),
      h("details", { class: "rules" }, h("summary", {}, "📖 規則"), h("div", { html: rich(pub.rules || "") })));
    return box;
  }
  if (ph === "over") {
    const order = pub.ranking || [];
    ap(box, h("h2", { class: "win-title" }, pub.winner ? `👑 ${pName(pub.winner)} 吸爆烤餅成功！` : "🏁 牌局結束"),
      pub.endNote ? h("p", { class: "muted" }, pub.endNote) : null,
      h("ol", { class: "rank" }, ...order.map((r) => h("li", {}, `${r.name}　${r.count} 張 · 出了 ${r.plays} 張牌`))),
      h("button", { class: "btn primary", onclick: () => act("again") }, "🧇 同一批人再來一局"));
    return box;
  }
  if (ph === "pending") {
    const pd = pub.pending;
    const sig = JSON.stringify([pd.kind, pd.actor, pd.card?.k, pd.chain.length]);
    const fresh = sig !== lastPendingSig; lastPendingSig = sig;
    if (pd.kind === "win") {
      ap(box, h("h2", { class: "glow" }, `🧇 ${pName(pd.actor)} 撐住 10 張了！`),
        h("p", {}, "有「擋勝利」反制的人，趕快出手！"));
    } else {
      ap(box, h("div", { class: "who" }, `${pName(pd.actor)} 出牌` + (pd.target ? ` → ${pName(pd.target)}` : "")),
        cardEl(pd.card, { cls: "big " + (fresh ? "fly" : "") }));
    }
    if (pd.chain.length) {
      ap(box, h("div", { class: "chain" }, ...pd.chain.map((x, i) =>
        h("div", { class: "chain-item" + (i === pd.chain.length - 1 && fresh ? " slam" : "") }, `🟩 ${pName(x.by)}「${x.card.n}」`, h("small", {}, x.card.s)))));
    }
    ap(box, h("div", { class: "muted" }, "反制時間"), timerBar(pub.deadline, 10));
    return box;
  }
  if (ph === "mini") return renderMini(box);
  // main / show
  const cur = pub.players.find((p) => p.turn);
  if (pub.last) {
    const top = pub.discardTop;
    if (top && top.k !== lastDiscard) { lastDiscard = top.k; }
    ap(box, h("div", { class: "last" },
      top ? cardEl(top, { cls: "small" }) : null,
      h("div", {}, h("div", { class: "last-head", html: rich(pub.last.head || "") }), h("div", { class: "last-body", html: rich(pub.last.body || "") }))));
  }
  ap(box, h("h2", { class: cur?.id === me ? "glow" : "" }, cur?.id === me ? "▶️ 輪到你了！" : `▶️ 輪到 ${cur?.name || "…"}`),
    ph === "show" ? h("p", { class: "muted" }, "下一位準備中……") : null);
  return box;
}

function renderMini(box) {
  const mn = pub.mini, m = mine || {};
  const titles = { rps: "✊ 猜拳", chair: "🪑 快搶！", type: "⌨️ 搶答", bomb: "💣 傳炸彈", bet: "🎲 押大小", vote: "🗳️ 投票" };
  ap(box, h("h2", {}, titles[mn.kind] || "小遊戲"), h("p", { class: "muted", html: rich(mn.desc || "") }));
  const row = h("div", { class: "row" });
  if (mn.kind === "rps" && m.canRps) for (const [n, e] of [["剪", "✌️"], ["石", "✊"], ["布", "🖐️"]]) ap(row, h("button", { class: "btn huge", onclick: () => act("rps", { key: n }) }, e));
  if (mn.kind === "chair" && m.canGrab) ap(row, h("button", { class: "btn huge danger pulse", onclick: () => act("grab") }, "🪑 搶！"));
  if (mn.kind === "bomb") {
    ap(box, h("div", { class: "bomb-ball shake" }, "💣"), h("p", {}, `炸彈在 ${pName(mn.holder)} 手上 · 已經傳了 ${mn.passes} 次`));
    if (m.canPass) ap(row, h("button", { class: "btn huge danger pulse", onclick: () => act("pass") }, "💨 往下丟！"));
  }
  if (mn.kind === "bet" && m.canBet) {
    ap(row, h("button", { class: "btn huge", onclick: () => act("bet", { key: "小" }) }, "⬇️ 小（1～14）"),
      h("button", { class: "btn huge", onclick: () => act("bet", { key: "大" }) }, "⬆️ 大（15～28）"));
  }
  if (mn.kind === "vote" && m.canVote) {
    for (const p of pub.players.filter((p) => p.id !== me)) ap(row, h("button", { class: "btn vote", onclick: () => act("vote", { target: p.id }) }, avatar(p, "sm"), p.name));
  }
  ap(box, row);
  if (mn.kind === "type" && m.canType) {
    const inp = h("input", { class: "type-in", placeholder: `快打「${mn.word}」`, autofocus: true });
    inp.value = typeDraft;
    inp.addEventListener("input", () => { typeDraft = inp.value; });
    const go = () => { if (inp.value.trim()) { act("say", { text: inp.value }); inp.value = ""; typeDraft = ""; } };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    ap(box, h("div", { class: "row" }, inp, h("button", { class: "btn primary", onclick: go }, "送出")));
    setTimeout(() => inp.focus(), 50);
  }
  if (mn.deadline) ap(box, timerBar(mn.deadline, mn.total || 20));
  return box;
}

function renderHand() {
  const wrap = h("section", { class: "hand-wrap" });
  if (!mine) {
    const ph = pub.phase;
    ap(wrap, h("div", { class: "muted center-text" }, ph === "lobby" ? "按「加入」上桌" : "你在旁觀這桌"));
    return wrap;
  }
  const cards = mine.cards || [];
  const playable = new Set(mine.playable || []), counter = new Set(mine.counterable || []);
  const head = h("div", { class: "hand-head" },
    h("div", {}, h("b", {}, `🃏 你的手牌 · ${cards.length} 張`), cards.length === 10 ? h("span", { class: "tag hot" }, "🧇 剛好 10！") : null),
    h("div", { class: "row" },
      mine.canDraw ? h("button", { class: "btn primary", onclick: () => { selected = null; act("draw"); } }, "📚 抽 1 張（結束回合）") : null));
  ap(wrap, head);
  const hand = h("div", { class: "hand" });
  cards.forEach((c, i) => {
    const can = playable.has(c.k) || counter.has(c.k);
    const el = cardEl(c, {
      cls: `${can ? "can" : "dim"} ${counter.has(c.k) ? "counter" : ""} ${selected === c.k ? "sel" : ""}`,
      onclick: () => { selected = selected === c.k ? null : c.k; targetFor = null; render(); },
    });
    el.style.setProperty("--i", i);
    ap(hand, el);
  });
  ap(wrap, hand);
  if (mine.myTraps?.length) ap(wrap, h("div", { class: "muted small" }, "你蓋的陷阱：" + mine.myTraps.map((t) => `${t.e} ${t.n}`).join("、")));
  // 選中的牌：詳細＋動作
  const c = cards.find((x) => x.k === selected);
  if (c) {
    const isCounter = counter.has(c.k), isPlay = playable.has(c.k);
    const bar = h("div", { class: "detail" },
      h("div", {}, h("b", {}, `${c.e} ${c.n}`), h("span", { class: "muted" }, `　${TYPE[c.t].name}`), h("div", {}, c.s), c.f ? h("div", { class: "muted small" }, `「${c.f}」`) : null));
    if (isCounter) ap(bar, h("button", { class: "btn go pulse", onclick: () => { act("counter", { key: c.k }); selected = null; } }, "🟩 打出反制！"));
    else if (isPlay && c.t === "T") ap(bar, h("button", { class: "btn danger", onclick: () => { act("play", { key: c.k }); selected = null; } }, "🂠 蓋這張陷阱"));
    else if (isPlay && c.tgt) {
      if (targetFor === c.k) {
        const row = h("div", { class: "row" }, h("span", { class: "muted" }, "對誰？"));
        for (const p of pub.players.filter((p) => p.id !== me)) ap(row, h("button", { class: "btn vote", onclick: () => { act("play", { key: c.k, target: p.id }); selected = null; targetFor = null; } }, avatar(p, "sm"), `${p.name}（${p.count}）`));
        ap(bar, row);
      } else ap(bar, h("button", { class: "btn go", onclick: () => { targetFor = c.k; render(); } }, "🎯 選目標"));
    } else if (isPlay) ap(bar, h("button", { class: "btn go", onclick: () => { act("play", { key: c.k }); selected = null; } }, "▶️ 打出"));
    else ap(bar, h("span", { class: "muted small" }, mine.why?.[c.k] || "現在不能打這張"));
    ap(wrap, bar);
  }
  return wrap;
}

// ───────── 開始 ─────────
(async () => {
  try {
    const { token } = await login();
    bootStep("進入牌桌");
    connect(token);
  } catch (e) {
    console.error(e);
    if (!$("#boot-text").textContent.includes("叫不醒")) bootStep("出錯了 😵", esc(e.message || e));
  }
})();
setInterval(() => send({ type: "ping" }), 20000);
