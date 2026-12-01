# 吸爆烤餅 · Discord 遊戲畫面（Activity）

小凪的吸爆烤餅可以在 Discord 裡開一個全螢幕的遊戲畫面。手牌直接點著打，出牌、反制、炸彈、搶答都有動畫。
遊戲規則跟邏輯還是跑在你手機上的小凪，這個專案只放「畫面」和「轉送伺服器」，架在 Render 上。

```
玩家的 Discord（遊戲畫面） ⇄ Render：nagi-kb-api（轉送） ⇄ 你手機上的小凪
                 ↑ 畫面本身放在 Render：nagi-kb-web（不會睡覺）
```

> ⏳ **要等一下的原因**：nagi-kb-api 用的是 Render 免費方案，閒置 15 分鐘就會睡著，叫醒要 30～60 秒。
> 畫面會先跳出「正在叫醒遊戲伺服器」和進度條。只要有牌局在進行，小凪就會一直連著它，它不會睡著；
> 牌局結束 30 分鐘後小凪才斷開，讓它回去睡覺、省免費時數。

---

## 一、Discord 開發者後台（https://discord.com/developers/applications → 選小凪）

1. **OAuth2** 頁：
   - 記下 **Client ID**，按 Reset Secret 拿到 **Client Secret**（只會顯示一次）。
   - Redirects 加一個 `https://127.0.0.1`（Activity 登入規定要有一個，填這個就好）。
2. **Activities → Settings**：打開 **Enable Activities**。平台把 Web、iOS、Android 都勾起來。
3. **Activities → URL Mappings**（等第二步 Render 架好、拿到網址後再填）：

   | PREFIX | TARGET |
   |---|---|
   | `/` | `nagi-kb-web.onrender.com` |
   | `/api` | `nagi-kb-api.onrender.com/api` |
   | `/cdn` | `cdn.discordapp.com` |

   TARGET 不要加 `https://`。網址用 Render 實際給你的，名字可能不同。

## 二、Render（用 Blueprint 一次建好）

1. 把這個資料夾推到 GitHub（新開一個 repo，例如 `nagi-kb-activity`）。
2. Render → **New → Blueprint** → 選這個 repo，它會讀 `render.yaml` 建出兩個服務。
3. 建立時會問你要填的環境變數：
   - `nagi-kb-api`：`DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET`
   - `nagi-kb-web`：`DISCORD_CLIENT_ID`（打包畫面時會用到）
   - `BRIDGE_SECRET` 會自動產生。到 nagi-kb-api → Environment **複製下來**，第三步要用。
4. 等兩個都部署成功，打開 `https://nagi-kb-api.onrender.com/api/health`，看到 `{"ok": true, ...}` 就對了。

## 三、小凪（Termux）

在啟動小凪之前設好兩個環境變數（可以寫進你的啟動腳本）：

```bash
export KB_ACTIVITY_URL="https://nagi-kb-api.onrender.com"
export KB_ACTIVITY_SECRET="（剛剛複製的 BRIDGE_SECRET）"
```

重開小凪，用 `/吸爆烤餅` 開桌，牌桌最下面會多一行「🎮 遊戲畫面」，按下去就會開啟。
沒設這兩個變數時，按鈕不會出現，其他功能完全不受影響。

## 常見問題

- **一直卡在「正在叫醒遊戲伺服器」超過 3 分鐘**：去 Render 看 nagi-kb-api 的 Logs，有沒有部署失敗。
- **畫面顯示「等小凪連線中」**：小凪沒連上轉送伺服器。檢查 Termux 那兩個環境變數，以及小凪的 log 有沒有出現 `[Activity] 已連上遊戲伺服器`。
- **登入失敗**：Client ID、Secret 填錯，或 OAuth2 少了 `https://127.0.0.1`。
- **頭像沒出來**：URL Mappings 少了 `/cdn` 那一行。
- **按「遊戲畫面」說開不起來**：Activities 還沒啟用。

## 本機測試（不經過 Discord）

```bash
npm ci && npm run build
BRIDGE_SECRET=test ALLOW_MOCK=1 python server/app.py
# 瀏覽器開 http://localhost:8080/?mock=玩家ID&guild=伺服器ID&channel=頻道ID
```
