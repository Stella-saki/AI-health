-- ============================================================
-- 暖阳伴 admin profile 修复 V11 - 修正版
-- 错误原因：auth.uid() 只有在用户登录会话里才有值，
--           SQL Editor 执行时返回 null → profiles.id 违反 NOT NULL
-- ============================================================

-- 先查 auth.users 里有没有这个邮箱（确认一下）
SELECT id, email, created_at FROM auth.users WHERE email = '623314061@qq.com';

-- 1. 确保 DEFAULT 机构存在
INSERT INTO orgs (name, code) VALUES ('默认机构', 'DEFAULT') ON CONFLICT (code) DO NOTHING;

-- 2. 给 admin 用户补档案（直接从 auth.users 取 id）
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
  org_id = EXCLUDED.org_id,
  role   = EXCLUDED.role,
  name   = COALESCE(EXCLUDED.name, profiles.name);

-- 3. 验证
SELECT
  (SELECT id FROM orgs WHERE code='DEFAULT') AS default_org_id,
  (SELECT role FROM profiles WHERE id = (SELECT id FROM auth.users WHERE email='623314061@qq.com')) AS admin_role,
  (SELECT org_id FROM profiles WHERE id = (SELECT id FROM auth.users WHERE email='623314061@qq.com')) AS admin_org_id;
