// 打包畫面：node build.mjs（Render Static Site 的 Build Command 會跑這個）
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "fs";
const out = "web/dist";
mkdirSync(out, { recursive: true });
await build({ entryPoints: ["web/src/main.js"], bundle: true, minify: true, format: "iife", target: "es2020", outfile: `${out}/app.js` });
const id = process.env.DISCORD_CLIENT_ID || "";
if (!id) console.warn("⚠️ 沒設 DISCORD_CLIENT_ID，在 Discord 裡會登入失敗（本機測試可忽略）");
writeFileSync(`${out}/index.html`, readFileSync("web/src/index.html", "utf8").replace("__CLIENT_ID__", id));
copyFileSync("web/src/style.css", `${out}/style.css`);
console.log("✅ 畫面打包完成 →", out);
