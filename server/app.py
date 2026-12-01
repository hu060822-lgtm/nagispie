"""
牧瀨_凪 · 吸爆烤餅 Activity 伺服器（放在 Render 的 Web Service）

角色：Discord Activity 畫面（瀏覽器） ⇄ 這台伺服器 ⇄ 你手機上的小凪 Bot
  - 遊戲邏輯全部還在小凪那邊，這裡只負責「轉送」：
    畫面 → 這裡 → 小凪：玩家按了什麼
    小凪 → 這裡 → 畫面：最新的牌桌（每個人只拿得到自己的手牌）
  - /api/token：Discord 登入用（把 code 換成 access token）

需要的環境變數：
  DISCORD_CLIENT_ID      Discord 應用程式的 Client ID
  DISCORD_CLIENT_SECRET  Discord 應用程式的 Client Secret
  BRIDGE_SECRET          隨便一串夠長的密碼，小凪那邊的 KB_ACTIVITY_SECRET 要填一樣的
  ALLOW_MOCK             （只在本機測試用）設成 1 可以不經 Discord 登入
"""
import asyncio
import json
import os
import time
import uuid

import aiohttp
from aiohttp import web

CLIENT_ID = os.environ.get("DISCORD_CLIENT_ID", "")
CLIENT_SECRET = os.environ.get("DISCORD_CLIENT_SECRET", "")
BRIDGE_SECRET = os.environ.get("BRIDGE_SECRET", "")
ALLOW_MOCK = os.environ.get("ALLOW_MOCK") == "1"
WEB_DIR = os.environ.get("WEB_DIR", os.path.join(os.path.dirname(__file__), "..", "web", "dist"))
API = "https://discord.com/api/v10"

bot_ws = None                      # 小凪的連線（同時只會有一條）
clients = {}                       # ws -> {"uid": str, "gid": str, "name": str}
latest = {}                        # gid -> 小凪最後送來的 {"public":..., "hands":...}
token_cache = {}                   # access_token -> (uid, name, 到期時間)
started = time.time()


def clients_of(gid):
    return [ws for ws, c in clients.items() if c["gid"] == gid]


async def send(ws, obj):
    try:
        await ws.send_str(json.dumps(obj, ensure_ascii=False))
    except Exception:
        pass


def view_for(gid, uid):
    st = latest.get(gid)
    if not st:
        return {"type": "state", "public": None, "me": None}
    return {"type": "state", "public": st.get("public"), "me": (st.get("hands") or {}).get(uid)}


async def broadcast_state(gid):
    for ws in clients_of(gid):
        await send(ws, view_for(gid, clients[ws]["uid"]))


async def bot_status_to_all():
    for ws in list(clients):
        await send(ws, {"type": "status", "bot": bot_ws is not None})


async def tell_bot(obj):
    if bot_ws is not None:
        await send(bot_ws, obj)
        return True
    return False


# ── HTTP ──────────────────────────────
async def health(request):
    return web.json_response({"ok": True, "bot": bot_ws is not None, "clients": len(clients),
                              "uptime": int(time.time() - started)})


async def token(request):
    body = await request.json()
    code = body.get("code")
    if not code:
        return web.json_response({"error": "no code"}, status=400)
    async with aiohttp.ClientSession() as s:
        async with s.post(f"{API}/oauth2/token", data={"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET,
                                                       "grant_type": "authorization_code", "code": code},
                          headers={"Content-Type": "application/x-www-form-urlencoded"}) as r:
            data = await r.json()
    if "access_token" not in data:
        return web.json_response({"error": data}, status=400)
    return web.json_response({"access_token": data["access_token"]})


async def who(access_token):
    hit = token_cache.get(access_token)
    if hit and hit[2] > time.time():
        return hit[0], hit[1]
    async with aiohttp.ClientSession() as s:
        async with s.get(f"{API}/users/@me", headers={"Authorization": f"Bearer {access_token}"}) as r:
            if r.status != 200:
                return None, None
            u = await r.json()
    name = u.get("global_name") or u.get("username") or "玩家"
    token_cache[access_token] = (str(u["id"]), name, time.time() + 1800)
    return str(u["id"]), name


# ── 畫面（玩家）的 WebSocket ──────────────────
async def client_ws(request):
    ws = web.WebSocketResponse(heartbeat=25)
    await ws.prepare(request)
    me = None
    try:
        async for msg in ws:
            if msg.type != aiohttp.WSMsgType.TEXT:
                continue
            try:
                data = json.loads(msg.data)
            except ValueError:
                continue
            t = data.get("type")
            if t == "hello":
                if ALLOW_MOCK and data.get("mock"):
                    uid, name = str(data["mock"]), f"測試{str(data['mock'])[-3:]}"
                else:
                    uid, name = await who(data.get("token", ""))
                gid = str(data.get("guild") or "")
                if not uid or not gid:
                    await send(ws, {"type": "error", "text": "登入失敗，請關掉再開一次。"})
                    break
                me = {"uid": uid, "gid": gid, "name": name, "channel": str(data.get("channel") or "")}
                first = not clients_of(gid)
                clients[ws] = me
                await send(ws, {"type": "welcome", "uid": uid, "bot": bot_ws is not None})
                await send(ws, view_for(gid, uid))
                if first or True:
                    await tell_bot({"type": "watch", "gid": gid})
            elif t == "act" and me:
                rid = uuid.uuid4().hex[:8]
                ok = await tell_bot({"type": "act", "rid": rid, "gid": me["gid"], "uid": me["uid"],
                                     "channel": me["channel"], "act": data.get("act"), "key": data.get("key"),
                                     "target": data.get("target"), "text": data.get("text")})
                if not ok:
                    await send(ws, {"type": "toast", "text": "小凪還沒連上，稍等一下再按。", "bad": True})
            elif t == "ping":
                await send(ws, {"type": "pong"})
    finally:
        info = clients.pop(ws, None)
        if info and not clients_of(info["gid"]):
            await tell_bot({"type": "unwatch", "gid": info["gid"]})
    return ws


# ── 小凪的 WebSocket ──────────────────
async def bridge_ws(request):
    global bot_ws
    if not BRIDGE_SECRET or request.headers.get("Authorization") != f"Bearer {BRIDGE_SECRET}":
        return web.Response(status=401, text="bad secret")
    ws = web.WebSocketResponse(heartbeat=25)
    await ws.prepare(request)
    if bot_ws is not None:
        await bot_ws.close()
    bot_ws = ws
    print("[bridge] 小凪連上了")
    await bot_status_to_all()
    for gid in {c["gid"] for c in clients.values()}:
        await send(ws, {"type": "watch", "gid": gid})
    try:
        async for msg in ws:
            if msg.type != aiohttp.WSMsgType.TEXT:
                continue
            data = json.loads(msg.data)
            t = data.get("type")
            if t == "state":
                gid = str(data["gid"])
                latest[gid] = {"public": data.get("public"), "hands": data.get("hands") or {}}
                await broadcast_state(gid)
            elif t in ("result", "toast"):
                for c_ws in clients_of(str(data.get("gid"))):
                    if clients[c_ws]["uid"] == str(data.get("uid")):
                        for text in data.get("toasts") or ([data["text"]] if data.get("text") else []):
                            await send(c_ws, {"type": "toast", "text": text, "bad": bool(data.get("bad"))})
    finally:
        if bot_ws is ws:
            bot_ws = None
            print("[bridge] 小凪斷線")
            await bot_status_to_all()
    return ws


async def ticker(app):
    async def loop():
        while True:
            await asyncio.sleep(20)
            await tell_bot({"type": "tick", "watching": sorted({c["gid"] for c in clients.values()})})
    app["ticker"] = asyncio.create_task(loop())


def make_app():
    app = web.Application()
    for pre in ("/api", ""):              # Discord 的網址對應有沒有把 /api 拿掉都接得到
        app.router.add_get(f"{pre}/health", health)
        app.router.add_post(f"{pre}/token", token)
        app.router.add_get(f"{pre}/ws", client_ws)
    app.router.add_get("/bridge", bridge_ws)
    if os.path.isdir(WEB_DIR):            # 本機測試時也順便提供畫面（正式環境畫面放 Render Static Site）
        async def index(request):
            return web.FileResponse(os.path.join(WEB_DIR, "index.html"))
        app.router.add_get("/", index)
        app.router.add_static("/", WEB_DIR)
    app.on_startup.append(ticker)
    return app


if __name__ == "__main__":
    web.run_app(make_app(), port=int(os.environ.get("PORT", "8080")))
