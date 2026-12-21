-- ============================================================
-- 暖阳伴 RLS 紧急修复 V10 —— 打通匿名呼救链路
-- 问题：V9 RLS REVOKE ALL FROM anon 导致老人端（anon key）
--       写入 alerts / emergency_events 被 401 拒绝，
--       机构端完全收不到呼救事件。
-- 安全折中：
--   anon 只能 INSERT alerts / emergency_events（不能 SELECT/UPDATE/DELETE）
--   插入时 org_id 自动填 DEFAULT，防止跨机构污染
-- ============================================================

-- 1. 给 anon 恢复这两张表的 INSERT
GRANT INSERT ON TABLE alerts           TO anon;
GRANT INSERT ON TABLE emergency_events TO anon;

-- 2. 删除之前可能残留的 anon 策略（防重复执行报错）
DROP POLICY IF EXISTS anon_insert_alerts           ON alerts;
DROP POLICY IF EXISTS anon_insert_emergency_events ON emergency_events;

-- 3. alerts 表：anon 可以 INSERT，但 org_id 必须等于 DEFAULT 机构
--    （elder.html 写入时会带 elder_id，允许它）
CREATE POLICY anon_insert_alerts ON alerts
  FOR INSERT TO anon
  WITH CHECK (org_id = (SELECT id FROM orgs WHERE code = 'DEFAULT'));

-- 4. emergency_events 表：同上
CREATE POLICY anon_insert_emergency_events ON emergency_events
  FOR INSERT TO anon
  WITH CHECK (org_id = (SELECT id FROM orgs WHERE code = 'DEFAULT'));

-- 5. 确保 DEFAULT 机构存在（V9 已创建，这里做幂等）
INSERT INTO orgs (name, code) VALUES ('默认机构', 'DEFAULT') ON CONFLICT (code) DO NOTHING;

-- 6. 给 Supabase Realtime 恢复 anon 的订阅权限
--    注意：alter publication add table 幂等需 DO block，直接 ADD 会报已存在
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'alerts')
    THEN ALTER PUBLICATION supabase_realtime ADD TABLE alerts; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'emergency_events')
    THEN ALTER PUBLICATION supabase_realtime ADD TABLE emergency_events; END IF;
END $$;

-- 7. 志愿者注册：anon 可以 INSERT volunteers（注册入口在 staff.html）
--    限制：只能填自己的基本信息，status 必须是 pending（审核中）
GRANT INSERT ON TABLE volunteers TO anon;
DROP POLICY IF EXISTS anon_register_volunteer ON volunteers;
CREATE POLICY anon_register_volunteer ON volunteers
  FOR INSERT TO anon
  WITH CHECK (
    org_id = (SELECT id FROM orgs WHERE code = 'DEFAULT')
    AND status = 'pending'
  );

-- 8. 验证（执行后可以删）
-- SELECT * FROM pg_policies WHERE polname LIKE 'anon_%';
-- SELECT has_table_privilege('anon', 'alerts', 'INSERT');
-- SELECT has_table_privilege('anon', 'emergency_events', 'INSERT');
-- SELECT has_table_privilege('anon', 'volunteers', 'INSERT');
