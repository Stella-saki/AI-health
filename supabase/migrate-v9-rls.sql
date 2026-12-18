-- ============================================================
-- 暖阳伴 V9 · RLS 行级安全收紧 + 公共端会话（P4）
-- 前置：已执行 migrate-v8-multi-org.sql，且员工可通过 Supabase Auth 登录
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行
-- 特性：幂等；业务表只允许本机构员工 JWT 访问；老人/家属/志愿者走服务端白名单 API
-- 注意：service_role 只存服务端；本脚本不会向 anon/authenticated 开放公共端会话表
-- ============================================================

-- 1. 公共端随机会话：数据库只保存 SHA-256 令牌哈希，明文令牌仅签发时返回一次
CREATE TABLE IF NOT EXISTS public_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text UNIQUE NOT NULL,
  role         text NOT NULL CHECK (role IN ('elder', 'family', 'volunteer')),
  org_id       uuid NOT NULL REFERENCES orgs(id),
  elder_id     text REFERENCES elders(id) ON DELETE CASCADE,
  volunteer_id text REFERENCES volunteers(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz DEFAULT now(),
  CHECK (
    (role IN ('elder', 'family') AND elder_id IS NOT NULL AND volunteer_id IS NULL)
    OR (role = 'volunteer' AND volunteer_id IS NOT NULL AND elder_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_public_sessions_expires ON public_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_public_sessions_org ON public_sessions(org_id);

-- 2. 志愿者登录口令：仅本机构员工可查；志愿者端通过手机号/编号 + 口令登录
ALTER TABLE volunteers ADD COLUMN IF NOT EXISTS access_code text;
UPDATE volunteers
SET access_code = upper(substr(md5(id || ':' || gen_random_uuid()::text), 1, 10))
WHERE access_code IS NULL;
ALTER TABLE volunteers ALTER COLUMN access_code SET NOT NULL;
ALTER TABLE volunteers ALTER COLUMN access_code
  SET DEFAULT upper(substr(md5(gen_random_uuid()::text), 1, 10));
CREATE UNIQUE INDEX IF NOT EXISTS idx_volunteers_access_code ON volunteers(access_code);

-- 3. 回填并强制业务归属，禁止无机构数据进入
INSERT INTO orgs (name, code) VALUES ('默认机构', 'DEFAULT') ON CONFLICT (code) DO NOTHING;
UPDATE elders           SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE alerts           SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE daily_records    SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE care_tasks       SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE volunteers       SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE work_orders      SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE medications      SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE emergency_events SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;
UPDATE care_staff       SET org_id = (SELECT id FROM orgs WHERE code='DEFAULT') WHERE org_id IS NULL;

ALTER TABLE elders           ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE alerts           ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE daily_records    ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE care_tasks       ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE volunteers       ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE work_orders      ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE medications      ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE emergency_events ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE care_staff       ALTER COLUMN org_id SET NOT NULL;

-- 4. RLS 辅助函数：只从当前 JWT 对应的员工档案取机构/角色，禁止信任前端传值
CREATE OR REPLACE FUNCTION public.current_org()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.org_id FROM public.profiles AS p WHERE p.id = auth.uid() LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.current_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.role FROM public.profiles AS p WHERE p.id = auth.uid() LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.current_org() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_org() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_role() TO authenticated;

-- 5. 清除目标表全部旧策略（包括全部 Allow anon full），再按同一规则重建
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'orgs', 'profiles', 'public_sessions', 'elders', 'alerts', 'daily_records',
        'care_tasks', 'volunteers', 'work_orders', 'medications', 'emergency_events', 'care_staff'
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;

ALTER TABLE orgs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE elders          ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_records   ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_tasks      ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteers      ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_orders     ENABLE ROW LEVEL SECURITY;
ALTER TABLE medications     ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_staff      ENABLE ROW LEVEL SECURITY;

-- 6. 机构与员工档案：本人机构可读；本人资料可读，admin 可读本机构员工；写操作仅服务端
CREATE POLICY staff_read_own_org ON orgs
  FOR SELECT TO authenticated USING (id = public.current_org());

CREATE POLICY staff_read_profiles ON profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR (org_id = public.current_org() AND public.current_role() = 'admin')
  );

-- 7. 所有业务表：本机构 admin/nurse/doctor 可读，其他机构与匿名用户均不可读
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'elders', 'alerts', 'daily_records', 'care_tasks', 'volunteers',
    'work_orders', 'medications', 'emergency_events', 'care_staff'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY staff_read ON public.%I FOR SELECT TO authenticated USING (org_id = public.current_org())',
      t
    );
  END LOOP;
END $$;

-- 8. admin/nurse 可维护大部分本机构业务；doctor 保持只读
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'elders', 'alerts', 'daily_records', 'care_tasks', 'medications', 'care_staff'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY staff_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (org_id = public.current_org() AND public.current_role() IN (''admin'', ''nurse''))',
      t
    );
    EXECUTE format(
      'CREATE POLICY staff_update ON public.%I FOR UPDATE TO authenticated USING (org_id = public.current_org() AND public.current_role() IN (''admin'', ''nurse'')) WITH CHECK (org_id = public.current_org() AND public.current_role() IN (''admin'', ''nurse''))',
      t
    );
    EXECUTE format(
      'CREATE POLICY staff_delete ON public.%I FOR DELETE TO authenticated USING (org_id = public.current_org() AND public.current_role() IN (''admin'', ''nurse''))',
      t
    );
  END LOOP;
END $$;

-- 9. 志愿者档案与收益工单：读为本机构员工，写仅 admin；志愿者本人由服务端代理
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['volunteers', 'work_orders'] LOOP
    EXECUTE format(
      'CREATE POLICY staff_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (org_id = public.current_org() AND public.current_role() = ''admin'')',
      t
    );
    EXECUTE format(
      'CREATE POLICY staff_update ON public.%I FOR UPDATE TO authenticated USING (org_id = public.current_org() AND public.current_role() = ''admin'') WITH CHECK (org_id = public.current_org() AND public.current_role() = ''admin'')',
      t
    );
    EXECUTE format(
      'CREATE POLICY staff_delete ON public.%I FOR DELETE TO authenticated USING (org_id = public.current_org() AND public.current_role() = ''admin'')',
      t
    );
  END LOOP;
END $$;

-- 10. 应急联动要求 admin/nurse/doctor 均可处置，但不能跨机构
CREATE POLICY staff_insert ON emergency_events
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.current_org() AND public.current_role() IN ('admin', 'nurse', 'doctor'));
CREATE POLICY staff_update ON emergency_events
  FOR UPDATE TO authenticated
  USING (org_id = public.current_org() AND public.current_role() IN ('admin', 'nurse', 'doctor'))
  WITH CHECK (org_id = public.current_org() AND public.current_role() IN ('admin', 'nurse', 'doctor'));
CREATE POLICY staff_delete ON emergency_events
  FOR DELETE TO authenticated
  USING (org_id = public.current_org() AND public.current_role() IN ('admin', 'nurse', 'doctor'));

-- 11. 明确收回匿名权限；public_sessions 不向浏览器角色授予任何权限
REVOKE ALL ON TABLE orgs, profiles, public_sessions FROM anon, authenticated;
REVOKE ALL ON TABLE elders, alerts, daily_records, care_tasks, volunteers,
  work_orders, medications, emergency_events, care_staff FROM anon;

GRANT SELECT ON TABLE orgs, profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE elders, alerts, daily_records,
  care_tasks, volunteers, work_orders, medications, emergency_events, care_staff TO authenticated;
GRANT ALL ON TABLE public_sessions TO service_role;

-- 12. 自检：脚本结束后不应再存在旧的匿名全开策略
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND policyname LIKE 'Allow anon full%'
  ) THEN
    RAISE EXCEPTION '仍存在 Allow anon full 策略，请检查迁移日志';
  END IF;
END $$;

-- 建议随后执行 scripts/verify-rls.js 做匿名拒绝、A/B 机构隔离和员工 CRUD 实测。
