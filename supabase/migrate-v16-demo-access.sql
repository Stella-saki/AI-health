-- ============================================================
-- 暖阳伴 V16 · 阶段一：恢复 anon 读取 + 云端实时订阅
-- 适用：演示/作业环境（演示期临时放开）。生产环境不要直接执行本文件。
--
-- 背景（已实测）：
--   用 deploy-config.js 里的 publishable/anon key 查 elders 返回
--   401 permission denied for table elders
--   （hint: GRANT SELECT ON public.elders TO anon）
--   → 不是没数据，是 v15 的 GRANT 没生效 / 被 v9 收回。
--
-- 执行位置：Supabase Dashboard → SQL Editor → New query → 全选粘贴 → Run
-- 可重复执行，不会重复插入、不会因 already member 报错中断。
-- ============================================================

-- ═══ 0. 先看现状（只读）═══
SELECT 'elders' AS t, count(*) AS rows FROM public.elders
UNION ALL SELECT 'volunteers', count(*) FROM public.volunteers
UNION ALL SELECT 'care_tasks', count(*) FROM public.care_tasks
UNION ALL SELECT 'alerts', count(*) FROM public.alerts
UNION ALL SELECT 'daily_records', count(*) FROM public.daily_records
UNION ALL SELECT 'work_orders', count(*) FROM public.work_orders
UNION ALL SELECT 'medications', count(*) FROM public.medications
UNION ALL SELECT 'profiles', count(*) FROM public.profiles
UNION ALL SELECT 'orgs', count(*) FROM public.orgs;

SELECT has_table_privilege('anon','public.elders','SELECT') AS anon_can_select_elders_before;

-- ═══ 1. 默认机构（幂等）═══
INSERT INTO public.orgs (id, name, code)
VALUES ('ec502e15-db02-44b1-b668-4cf1009a74ee', '默认机构', 'DEFAULT')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, code = EXCLUDED.code;

-- ═══ 2. 演示业务表：关闭 RLS + 给 anon / authenticated 授权 ═══
-- 只放开机构端直接读取的业务表；profiles / orgs / public_sessions 不在这个循环里。
-- orgs 下面单独只读放开，profiles 只给 authenticated，public_sessions 完全不动。
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'elders','volunteers','care_tasks','alerts','daily_records','work_orders',
    'medications','emergency_events','care_staff'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO anon, authenticated', tbl);
      RAISE NOTICE '已放开 %', tbl;
    ELSE
      RAISE NOTICE '跳过不存在的表 %', tbl;
    END IF;
  END LOOP;
END $$;

-- 员工真实登录（Supabase Auth）需要读 profiles；
-- profiles 不给 anon，避免未登录也能看员工档案。
GRANT SELECT ON TABLE public.profiles TO authenticated;
-- orgs 只含机构名/编码；迁移志愿者时外键检查也会用到。
-- 只需关闭它的 RLS 并允许读，不给写权限。
ALTER TABLE public.orgs DISABLE ROW LEVEL SECURITY;
GRANT SELECT ON TABLE public.orgs TO anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- ═══ 3. Realtime publication（幂等；已存在则跳过）═══
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'elders','volunteers','care_tasks','alerts','daily_records','work_orders',
    'medications','emergency_events','care_staff'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = tbl
       )
    THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
      RAISE NOTICE '已加入 Realtime: %', tbl;
    END IF;
  END LOOP;
END $$;

-- ═══ 4. 刷新 PostgREST schema cache（让权限立即生效）═══
NOTIFY pgrst, 'reload schema';

-- ═══ 5. 验证（都应返回 true；count 应与上面一致或更多）═══
SELECT has_table_privilege('anon','public.elders','SELECT')      AS anon_select_elders_after,
       has_table_privilege('anon','public.volunteers','SELECT')  AS anon_select_volunteers_after,
       has_table_privilege('anon','public.medications','SELECT') AS anon_select_medications_after,
       has_table_privilege('anon','public.care_tasks','SELECT')  AS anon_select_care_tasks_after;

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
  AND tablename IN ('elders','volunteers','care_tasks','alerts','daily_records','work_orders','medications','emergency_events')
ORDER BY tablename;

SELECT 'elders' AS t, count(*) AS rows FROM public.elders
UNION ALL SELECT 'volunteers', count(*) FROM public.volunteers
UNION ALL SELECT 'care_tasks', count(*) FROM public.care_tasks
UNION ALL SELECT 'medications', count(*) FROM public.medications;
