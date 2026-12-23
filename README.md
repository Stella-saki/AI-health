# 暖阳伴 · 智慧养老陪伴系统

真实可试用级落地原型：Supabase 为业务数据单一数据源，机构端真实 Supabase Auth + profiles 角色校验，居家/机构两条闭环分阶段验证。

## 本地启动

```bash
npm install
npm start            # Node API，默认 3000
node _static.js      # 静态页面，默认 8123
```

打开 `http://localhost:8123/index.html`。

服务端环境变量放在 `.env`（不要提交）：

- `SUPABASE_SERVICE_ROLE_KEY`
- `DEEPSEEK_API_KEY`

前端只使用 Supabase publishable key，模型供应商 Key 只在服务端。

## 数据库

按顺序执行：

1. `supabase/migrate-v16-demo-access.sql`
2. `supabase/migrate-v17-institution-loop.sql`

V17 未执行时，设备模拟器/护理打卡/AI 简报/家属绑定视图会明确报错；不会静默回退到假数据。

## 已跑通

- 机构端 Supabase Auth 登录、刷新保持、未登录拦截；
- 报警实时弹窗；
- 老人 SOS/危机词本地拦截写 `alerts`；
- 危机词同时生成 `care_tasks` 应急处置任务；
- 社区派单 → 志愿者接单/导航/打卡 → 收益工单 → 机构端工单；
- 老人语音叫单 / 家属代下单 → Supabase `care_tasks` → 志愿者接单/完成 → 收益工单 → 机构端“工单池”；旧 `ylh_orders_v1` 可通过迁移按钮补传；
- 老人/家属/志愿者 public_sessions 角色会话；
- AI 每日简报 DeepSeek 调用 + 超时本地兜底（本地 API）；
- 机构端生成 daily_briefs 医生版/家属版；家属端直接读取 `family_version` 并订阅 Realtime；
- 家属端体征/健康记录直接读取 Supabase `vital_signs` / `daily_records`，已移除硬编码假心率、假今日日志、假步数和假回拨号码；
- 设备模拟器明确标注“设备模拟数据”。

## 待执行/待部署

- 执行 V17 后验收机构闭环设备、护理记录、交接班、AI 简报保存；
- 公网部署 Render/Vercel/Netlify/Cloudflare；
- Render 服务部署完成后，在真机上按公网地址重新验收 APK。

## Android APK（2026-12-23 已重新打包）

- 用户版（老人端 + 家属端）：`apk/nuanyangban-user-debug.apk`
  - package：`com.nuanyangban.user`
- 志愿者版：`apk/nuanyangban-volunteer-debug.apk`
  - package：`com.nuanyangban.staff`
- 已用 Capacitor 9 同步当前最新 Web 资源并 `assembleDebug`。
- 旧文件 `apk/nuanyangban-staff-debug.apk`（12 月 10 日）已过期，不要安装。
- **注意**：APK 内 `deploy-config.js` 仍指向 `nuanyangban-push.onrender.com` / `nuanyangban-web.onrender.com`，而 Render 当前仍为 404；因此 APK 虽已重打包，跨网络 public_sessions / AI 仍要等公网服务部署后才能真实使用。

## 已知未迁移（不冒充已完成）

- 家属端仍有本地旧通道：`ylh_checkups_v1`（安排体检）、`ylh_nursing_v1`（护理动态）、`ylh_care_v1 / ylh_care_family_v1`（语音关怀）、`ylh_wxmsg_v1`（明确标注的模拟微信消息）；这些尚未迁移到 Supabase。
- 老人端“联系家属”通话仍为模拟；家属端回拨已改为真实 `tel:`，未登记电话时不再使用假号码。
- 视频通道未接入，页面只显示“待接入”，不伪造已接通。

## 部署

见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 医疗与隐私边界

- 不做诊断、不开处方、不提供用药建议；
- 设备模拟器明确标注，不冒充真实硬件；
- 不采集人脸/室内图像；卫生间只用雷达/声学；
- 老人危机词先在本地拦截，不依赖大模型；
- 视频通道当前未接入，页面已明确标注“待接入”，不伪造已接通状态。
