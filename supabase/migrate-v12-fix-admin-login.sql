-- ============================================================
-- 暖阳伴 admin 登录 V12 — 一键诊断 + 修复
-- 场景：Supabase Auth 登录后 sb-auth-token 落地但 admin.html 看不到 profile
-- 原因：profiles 表没有 623314061@qq.com 对应的档案行
-- 注意：SQL Editor 没有会话上下文 → auth.uid() 返回 null，必须查 auth.users 表
-- ============================================================

-- ═══════════════════════════════════════════════
-- PART 1: 诊断（只读，先跑这 4 条看结果）
-- ═══════════════════════════════════════════════
SELECT '1. auth.users 有 ' || count(*) || ' 行 623314061@qq.com' AS step FROM auth.users WHERE email='623314061@qq.com';
SELECT '2. profiles 有   ' || count(*) || ' 行 623314061@qq.com' AS step FROM profiles WHERE id IN (SELECT id FROM auth.users WHERE email='623314061@qq.com');
SELECT '3. orgs.DEFAULT    id=' || id FROM orgs WHERE code='DEFAULT';
SELECT '4. anon 可 INSERT alerts=' || has_table_privilege('anon','alerts','INSERT');

-- ═══════════════════════════════════════════════
-- PART 2: 如果 profiles 是 0 行，执行这段（幂等）
-- ═══════════════════════════════════════════════

-- 2a. 确保 orgs.DEFAULT 存在
INSERT INTO orgs (name, code) VALUES ('默认机构', 'DEFAULT') ON CONFLICT (code) DO NOTHING;

-- 2b. 从 auth.users 表直接拿 id 补档案（不用 auth.uid()！）
INSERT INTO profiles (id, org_id, role, name, phone)
SELECT
  u.id,
  (SELECT id FROM orgs WHERE code = 'DEFAULT'),
  'admin',
  '系统管理员',
  NULL
FROM auth.users u
WHERE u.email = '623314061@qq.com'
ON CONFLICT (id) DO UPDATE SET
  org_id   = EXCLUDED.org_id,
  role     = 'admin',
  name     = COALESCE(EXCLUDED.name, profiles.name);

-- 2c. 验证修复结果
SELECT
  '✓ admin_role  = ' || COALESCE(role, '--- 缺失 ---') AS v1,
  '✓ admin_org_id = ' || COALESCE(org_id::text, '--- 缺失 ---') AS v2
FROM profiles WHERE id = (SELECT id FROM auth.users WHERE email='623314061@qq.com');

-- ═══════════════════════════════════════════════
-- PART 3: 如果 auth.users 也是 0 行（连用户都没注册）
-- ═══════════════════════════════════════════════
-- 不要用 SQL 直接 INSERT auth.users（密码加密不可控）
-- 请手动：Supabase Dashboard → Authentication → Users → Add user
--   邮箱: 623314061@qq.com
--   密码: Nuanyangban@2026（临时，登录后请改）
--   创建后 → 勾上 Email Confirmed
-- 然后回来执行 PART 2
