# 暖阳伴 · 公网部署说明

> 当前代码已能完成静态前端构建：`npm run build` 产出 `dist/`。
> 但 Render 上的 `nuanyangban-web / nuanyangban-push` 目前仍是 404，尚未真正部署。
> 部署需要你登录自己的 Render / Vercel / Netlify / Cloudflare 账号并授权仓库；这一步无法由代码代替。

## 1. 部署前必须完成的数据库 SQL

在 Supabase Dashboard → SQL Editor 依次执行：

1. `supabase/migrate-v16-demo-access.sql`（演示期 anon 放行，已执行）
2. `supabase/migrate-v17-institution-loop.sql`（V17，仍待执行）

V17 现在额外包含 `family_bindings_safe` 视图，机构端“家属绑定”会读取它。

## 2. 推荐方案：Render Blueprint

仓库根目录已有 `render.yaml`，包含：

- `nuanyangban-web`：静态前端，发布目录 `dist`
- `nuanyangban-push`：Node 服务端，提供 `/api/public/*`、`/api/llm/chat`
- `nuanyangban-edge` / `nuanyangban-care`：可选的边缘网关/护理服务

步骤：

1. 把当前代码提交并推送到你账号下的 GitHub 仓库（当前 `origin` 是 `https://github.com/Stella-saki/AI-health.git`）。
2. Render Dashboard → **New → Blueprint** → 选择该仓库。
3. 按 `render.yaml` 创建服务。
4. 在 `nuanyangban-push` 服务中填写两个 Secret 环境变量：
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `DEEPSEEK_API_KEY`
5. 等待 `nuanyangban-web` 和 `nuanyangban-push` 状态变为 Live。

当前前端 `deploy-config.js` 的 cloud 地址已经指向：

- `https://nuanyangban-web.onrender.com`
- `https://nuanyangban-push.onrender.com`

如果 Render 自动分配的服务名不同，请修改 `deploy-config.js` 里的 `cloud.web / cloud.push`。

> 免费 Render 服务空闲后会休眠，首次访问可能需要等待 30–60 秒。网页静态和 API 可能分别唤醒。

## 3. 前端改用 Vercel / Netlify / Cloudflare Pages

前端可以直接静态托管：

- Build command：`npm run build`
- Output directory：`dist`
- Node 版本：20

前端会自动判断非 localhost 环境并使用 `deploy-config.js` 里的 cloud 地址。只要 `nuanyangban-push` 已部署，静态前端可以放在任意上述平台。

若 API 换了域名，必须同步修改 `deploy-config.js` 的 `cloud.push`。

## 4. 必须保留的架构约束

- 前端只放 Supabase publishable key；
- `SUPABASE_SERVICE_ROLE_KEY`、`DEEPSEEK_API_KEY` 只能放在 Render 服务端环境变量；
- 不要把这些密钥写进 HTML、JS、`deploy-config.js` 或 Android 代码；
- 不要为了“能跑”重新打开本地假数据或把历史 localhost API 写死到手机 APK。

## 5. 公网验收

部署完成后逐项验证：

1. `https://nuanyangban-push.onrender.com/healthz` 返回 200。
2. `https://nuanyangban-web.onrender.com/index.html` 正常渲染登录入口。
3. 机构端用 Supabase Auth 账号登录，刷新后仍保持。
4. 家居/老人端授权码激活、SOS 写 alerts。
5. 志愿者手机用 4G 登录，能收到社区端派单。
6. DeepSeek 简报能成功返回；超时应显示本地兜底来源。
7. 管理端“设备模拟器”明确标注“设备模拟数据”。

## 6. Android 同步重打包

API 公网地址稳定后，再重打 APK：

```bash
npm run build      # 生成前端资源
npm run build:user # 复制到 Capacitor 用户端（或 build:volunteer）
npx cap sync android
cd android && .\gradlew assembleDebug
```

当前 `android/` 目录和 Gradle 构建脚本已存在。重新打包前确认 `deploy-config.js` 的 cloud 地址与公网 API 一致。

## 7. 当前状态

- 静态构建：已验证，`dist/` 可生成。
- V17：未执行，机构闭环新表缺失。
- Render：服务未部署，仍为 404。
- GitHub：最新代码尚未提交/推送（远端可读性检查被凭据流程阻塞）。
-  Android：尚未同步重打包。
