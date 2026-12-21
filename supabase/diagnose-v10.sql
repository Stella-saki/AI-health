-- ============================================================
-- 暖阳伴 诊断脚本（一次性 SQL，在 Supabase SQL Editor 执行）
-- 目标：1) 机构登录失败 → profiles/orgs 档案问题
--       2) 手机呼救无反馈 → alerts 写入失败
-- 所有查询只读，不会改数据
-- ============================================================

-- ========== 1. DEFAULT 机构是否存在 ==========
SELECT id, name, code FROM orgs WHERE code = 'DEFAULT';

-- ========== 2. admin 员工档案是否存在 ==========
-- 把 'your-uuid' 换成 Supabase Auth 里 623314061@qq.com 这个用户的 id
-- (在 Supabase Dashboard → Authentication → Users → 点击该用户 → 复制 UUID)
SELECT id, org_id, role, name, phone FROM profiles WHERE id IN (
  SELECT id FROM auth.users WHERE email = '623314061@qq.com'
);

-- ========== 3. V10 RLS 是否生效（anon 能不能 INSERT）==========
SELECT has_table_privilege('anon', 'alerts', 'INSERT') AS anon_alerts_insert;
SELECT has_table_privilege('anon', 'emergency_events', 'INSERT') AS anon_emergency_insert;
SELECT has_table_privilege('anon', 'volunteers', 'INSERT') AS anon_vol_insert;

-- ========== 4. 策略是否创建成功 ==========
SELECT schemaname, tablename, policyname, permissive, roles, cmd
FROM pg_policies
WHERE schemaname = 'public' AND policyname LIKE 'anon_%'
ORDER BY tablename, policyname;

-- ========== 5. supabase_realtime 有没有 alerts/emergency_events ==========
SELECT tablename FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND tablename IN ('alerts','emergency_events');

-- ========== 6. 最近的 alerts（看有没有新写入）==========
SELECT id, created_at, type, level, status, elder_id, org_id
FROM alerts ORDER BY created_at DESC LIMIT 10;

-- ========== 7. 最近的 emergency_events ==========
SELECT id, created_at, type, source, elder_id, org_id
FROM emergency_events ORDER BY created_at DESC LIMIT 10;
