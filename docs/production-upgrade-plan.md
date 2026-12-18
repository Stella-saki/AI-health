# 暖阳平台上线改造方案
## 多机构隔离 + Supabase Auth 登录 + RLS 收紧 + LLM 密钥代理

版本：v1（待确认）
前置状态：单 Supabase 项目，9 张业务表，RLS anon 全开，前端写死 admin/123456，会话存 localStorage，LLM API Key 前端明文。

---

## 1. 改造目标

| 目标 | 现状 | 改造后 |
|---|---|---|
| 多机构隔离 | 所有数据混在一张表，仅靠前端过滤 | 每张业务表带 org_id，RLS 在数据库层强制隔离 |
| 真实账号体系 | admin/123456 写死，会话可伪造 | Supabase Auth 邮箱+密码，会话由 Supabase 签发 |
| 密钥安全 | LLM Key 明文下发浏览器 | Key 只存服务端，前端走代理接口 |
| 数据可恢复 | 无备份策略 | 每日备份 + 迁移前导出 |
| 老人端体验 | 授权码激活 | 保持不变（校验移到服务端） |

原则：**增量迁移、不丢现有数据、每阶段可独立验证、RLS 最后开启**。

---

## 2. 目标架构

```
机构(org) ──┬── 员工账号(profiles: admin/nurse/doctor) ── 邮箱+密码登录
            ├── 老人(elders.org_id) ── 授权码激活老人端 / 家属绑定
            ├── 志愿者(volunteers.org_id) ── 账号登录志愿者端
            └── 业务数据(alerts/care_tasks/... 均带 org_id)

浏览器 ──anon key + 用户JWT──> Supabase（RLS 按 org_id+角色鉴权）
浏览器 ──/api/llm/chat──> server 代理 ──> DeepSeek（Key 只在服务端）
```

关键认知：**只靠前端过滤不算隔离，RLS 才是真正的锁**。前端过滤只是减少流量。

---

## 3. 数据库改造（migrate-v8-multi-org.sql）

### 3.1 新增表

```sql
-- 机构/社区
CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,            -- 如：阳光社区服务中心
  code text UNIQUE,              -- 机构编码，用于员工注册归属
  contact text,
  created_at timestamptz DEFAULT now()
);

-- 员工档案（与 Supabase Auth 用户一一对应）
CREATE TABLE profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id uuid REFERENCES orgs(id),
  role text NOT NULL DEFAULT 'nurse',   -- admin / nurse / doctor
  name text,
  phone text,
  created_at timestamptz DEFAULT now()
);
```

### 3.2 业务表加租户字段

以下 9 张表统一执行：

```sql
ALTER TABLE elders ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
-- 同样处理：alerts / daily_records / care_tasks / volunteers
--          work_orders / medications / emergency_events / care_staff
CREATE INDEX IF NOT EXISTS idx_elders_org ON elders(org_id);
-- 每表同样建索引
```

### 3.3 存量数据回填（不丢数据）

```sql
INSERT INTO orgs (name, code) VALUES ('默认机构', 'DEFAULT') ON CONFLICT DO NOTHING;
UPDATE elders SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
-- 其余 8 张表同样回填
```

### 3.4 约束说明
- 新数据 `org_id` 必填由应用层保证（db.js 统一注入），数据库暂不加 NOT NULL，避免旧代码写入失败
- RLS 开启并稳定运行后，再评估是否加 NOT NULL

---

## 4. 认证与账号体系

### 4.1 登录方式（已确认）
- 机构员工：**Supabase Auth 邮箱 + 密码**
- 老人端：授权码激活（不变）
- 家属端：授权码/手机号绑定（不变，校验服务端化）
- 志愿者端：邮箱 + 密码（由机构管理员开通）

### 4.2 账号从哪来（重要设计决策）
**不开放公开注册**。员工账号由机构管理员在后台创建：
1. admin.html 新增「员工账号」页，填姓名/邮箱/角色/初始密码
2. 前端调用 `server/` 的 `POST /api/staff`（服务端持 service_role，调 Supabase Admin API 创建用户 + 写 profiles）
3. service_role **只允许出现在服务端环境变量**，绝不下发浏览器

### 4.3 登录流程改造
```
admin.html 登录页 → supabase.auth.signInWithPassword()
                 → 读 profiles 得到 org_id + role
                 → 进入工作台，所有查询自动带 org_id
```
- 废弃 `ylh_session_v1` 中的员工会话，改用 Supabase Session（自动刷新 token）
- 未登录访问 admin.html 直接跳登录页

---

## 5. RLS 策略设计（核心）

### 5.1 辅助函数

```sql
CREATE OR REPLACE FUNCTION current_org() RETURNS uuid
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT org_id FROM profiles WHERE id = auth.uid()
$$;

CREATE OR REPLACE FUNCTION current_role() RETURNS text
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT role FROM profiles WHERE id = auth.uid()
$$;
```

### 5.2 策略矩阵

| 表 | 读 | 写 |
|---|---|---|
| elders | 本机构员工；老人本人；已绑定家属 | 本机构 admin/nurse |
| alerts | 本机构员工；相关老人/家属 | 本机构员工 + 老人本人插入 |
| care_tasks | 本机构员工；被派单的志愿者 | admin/nurse 全部；志愿者只能更新自己接的单 |
| daily_records | 本机构员工；老人本人/家属 | 老人本人、本机构员工 |
| medications | 本机构员工 | 本机构 admin/nurse |
| volunteers / work_orders | 本机构员工；志愿者本人 | 本机构 admin |
| emergency_events | 本机构员工 | 本机构员工 |
| orgs | 本人所属机构 | 仅服务端 |
| profiles | 本人 + 本机构 admin | 仅服务端（创建/改角色） |

### 5.3 开启顺序（不能反）
1. 先建好策略但**保持现有 anon 全开策略不动**
2. 前端全部切换到 Auth 登录并验证通过
3. 删除 anon 全开策略 → 强制鉴权生效
4. 逐端回归测试

Realtime 订阅在 RLS 开启后自动按策略过滤，无需额外配置。

---

## 6. LLM 密钥代理（建议最优先，独立于其他改造）

### 6.1 问题
`deploy-config.js` 中的 DeepSeek API Key 明文下发，任何打开网页的人都能获取并盗刷。**如果该项目页面已经在公网可访问，建议立即去 DeepSeek 控制台吊销并重发 Key。**

### 6.2 方案
- `server/index.js` 新增 `POST /api/llm/chat`
  - 校验 Supabase JWT（未登录可先用简单 token 过渡）
  - 转发到 DeepSeek，Key 从环境变量读取
  - 简单限流：每用户 20 次/分钟
- 前端 `askLLM` 改为请求 `/api/llm/chat`，`deploy-config.js` 删除 apiKey 字段
- Render 部署时 Key 配在环境变量，不进仓库

---

## 7. 前端改造清单

| 文件 | 改动 |
|---|---|
| db.js | 统一从 Supabase Session 取身份；所有查询/写入自动注入 org_id；删除本地密码逻辑 |
| admin.html | 登录页接 Auth；新增「员工账号」页；退出登录调 signOut |
| staff.html | 志愿者 Auth 登录；只看自己的任务 |
| elder.html | 授权码激活改走服务端校验接口 |
| family.html | 绑定校验服务端化 |
| index.html | 三端入口不变 |
| server/index.js | +/api/llm/chat、+/api/staff、+/api/activate（授权码校验） |

---

## 8. 备份与运维

- **迁移前必做**：Supabase Dashboard → Database → Backups 手动导出，或本地 `pg_dump`
- 免费版：提供一个 `scripts/backup.js`（pg_dump 定时任务，Windows 计划任务每日执行）
- 付费版（可选）：Pro 含每日自动备份 + 时间点恢复
- 上线检查单：RLS 策略逐表验证 / service_role 不在前端 / LLM Key 已轮换 / 备份可恢复演练

---

## 9. 实施阶段与验证

| 阶段 | 内容 | 对用户的影响 | 验证方式 |
|---|---|---|---|
| P0 | 备份 + LLM Key 轮换（如已泄露） | 无 | 旧 Key 失效、新 Key 仅服务端 |
| P1 | v8 迁移：orgs/profiles/org_id + 回填 | 无 | REST 查各表 org_id 已填 |
| P2 | LLM 代理上线，前端切换 | 无 | 小暖对话正常，前端再无 Key |
| P3 | Auth 登录 + 员工账号页 | 员工改用邮箱密码登录 | 登录/退出/会话刷新正常 |
| P4 | RLS 策略上线，删 anon 全开 | 未登录无法访问数据 | A 机构账号查不到 B 机构数据 |
| P5 | 老人/家属/志愿者端校验服务端化 | 授权码流程不变 | 三端全流程回归 |
| P6 | 备份脚本 + 上线检查单 | 无 | 备份文件生成、恢复演练 |

每个阶段完成后我会做 REST + 浏览器实测，再进入下一阶段。

---

## 10. 风险与注意事项

1. **顺序风险**：RLS 不能在 Auth 切换完成前开启，否则所有端立刻白屏
2. **演示兼容**：现有 2 位老人和历史数据归入「默认机构」，演示账号数据不丢
3. **多机构后台**：第一期只做「单机构管理员管理本机构」，跨机构超管后台不在本期范围
4. **费用**：Supabase Auth 免费额度（5 万 MAU）足够；短信不需要（已选邮箱）；唯一可能费用是 Supabase Pro（可选）
5. **时间线**：P0–P2 可以立刻做且无感；P3 开始改变登录方式，建议约一个可以集中测试的时间
