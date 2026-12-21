-- ============================================================
-- 暖阳伴 默认管理员账号 SQL
-- 目标：让 admin@nuanyangban.com / admin / 623314061@qq.com
--       都能对应同一个 profiles 档案（role='admin', org_id 对齐）
-- 注意：auth.users 表不要用 SQL INSERT（密码加密不可控）
--       应该在 Supabase Dashboard → Auth → Users → Add user 创建
-- ============================================================

-- ═══ 1. 确保目标机构存在（用户指定 org_id 直接匹配）═══
-- 如果 orgs 表里已有这个 uuid，跳过；否则创建一条带这个 id 的
INSERT INTO orgs (id, name, code)
VALUES ('ec502e15-db02-44b1-b668-4cf1009a74ee', '默认机构（演示）', 'DEFAULT')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, code = EXCLUDED.code;

-- ═══ 2. 诊断：看哪些邮箱已在 auth.users 里 ═══
SELECT email, id, created_at FROM auth.users
WHERE email IN ('admin@nuanyangban.com', 'admin', '623314061@qq.com') OR email LIKE '%admin%';

-- ═══ 3. 给所有 auth.users 里的管理员邮箱补 profiles ═══
-- （不管哪个邮箱先注册，都对齐到同一个 role + org_id）
INSERT INTO profiles (id, org_id, role, name, phone)
SELECT
  u.id,
  'ec502e15-db02-44b1-b668-4cf1009a74ee'::uuid,
  'admin',
  COALESCE(p.name, '系统管理员（演示）'),
  NULL
FROM auth.users u
LEFT JOIN profiles p ON p.id = u.id
WHERE u.email IN ('admin@nuanyangban.com', 'admin', '623314061@qq.com')
ON CONFLICT (id) DO UPDATE SET
  org_id = 'ec502e15-db02-44b1-b668-4cf1009a74ee'::uuid,
  role   = 'admin',
  name   = COALESCE(EXCLUDED.name, profiles.name);

-- ═══ 4. 验证 ═══
SELECT
  u.email,
  p.role,
  p.org_id,
  p.name
FROM auth.users u
LEFT JOIN profiles p ON p.id = u.id
WHERE u.email IN ('admin@nuanyangban.com', 'admin', '623314061@qq.com');

-- ═══ 5. 如果 auth.users 里一个都没有 ═══
-- 请手动：Supabase Dashboard → Authentication → Users → Add user
--   email: admin@nuanyangban.com  (或 623314061@qq.com)
--   password: 123456
-- 创建后回来执行第 3 步 INSERT
