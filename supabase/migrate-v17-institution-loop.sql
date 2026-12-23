-- ============================================================
-- 暖阳伴 V17 · 机构养老闭环 B 基础表
-- 适用：演示/作业环境（沿用 V16 的演示期放行策略）
--
-- 覆盖：
--   devices          手环 / 毫米波雷达 / 智能床垫 / 声学设备（含模拟设备标记）
--   vital_signs      零操作设备写入的体征与事件
--   care_records     护工护理打卡记录
--   daily_briefs     AI 每日简报（医生版 / 家属版）与交接班摘要
--   medication_plans 用药计划（后续喂药任务使用）
--   family_bindings_safe 家属真实会话只读视图（不暴露 token_hash）
--   alerts           增加 is_simulated / device_id
--   medications      增加 expiry_date（过期预警）
--
-- 执行位置：Supabase Dashboard → SQL Editor → New query → 全选粘贴 → Run
-- 可重复执行。
-- ============================================================

-- ═══ 0. 为已有表补列 ═══
ALTER TABLE public.alerts ADD COLUMN IF NOT EXISTS is_simulated boolean NOT NULL DEFAULT false;
ALTER TABLE public.alerts ADD COLUMN IF NOT EXISTS device_id text;
ALTER TABLE public.medications ADD COLUMN IF NOT EXISTS expiry_date date;
ALTER TABLE public.care_tasks ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;

-- ═══ 1. 设备表 ═══
CREATE TABLE IF NOT EXISTS public.devices (
  id text PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  elder_id text REFERENCES public.elders(id) ON DELETE SET NULL,
  type text NOT NULL,                    -- band / radar / mattress / acoustic
  name text,
  location text,
  status text NOT NULL DEFAULT 'online', -- online / offline
  is_simulated boolean NOT NULL DEFAULT true,
  last_seen timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ═══ 2. 体征 / 设备事件表 ═══
CREATE TABLE IF NOT EXISTS public.vital_signs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.orgs(id) ON DELETE CASCADE,
  elder_id text REFERENCES public.elders(id) ON DELETE SET NULL,
  device_id text,
  device_type text,                      -- band / radar / mattress / acoustic
  metric text NOT NULL,                  -- hr / rr / spo2 / motion / fall / out_of_bed / device_offline
  value numeric,
  unit text,
  source text,
  is_simulated boolean NOT NULL DEFAULT true,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  raw jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vital_signs_org_time ON public.vital_signs (org_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_vital_signs_elder_time ON public.vital_signs (elder_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_vital_signs_metric ON public.vital_signs (metric);

-- ═══ 3. 护理打卡记录表 ═══
CREATE TABLE IF NOT EXISTS public.care_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  elder_id text REFERENCES public.elders(id) ON DELETE SET NULL,
  elder_name text,
  task_id uuid REFERENCES public.care_tasks(id) ON DELETE SET NULL,
  record_type text NOT NULL,             -- turnover / medication / vital_check / round / custom
  content text,
  value numeric,
  unit text,
  recorded_by text,
  shift text,
  is_simulated boolean NOT NULL DEFAULT false,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  raw jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_care_records_org_time ON public.care_records (org_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_care_records_elder_time ON public.care_records (elder_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_care_records_task ON public.care_records (task_id);

-- ═══ 4. AI 每日简报 / 交接班摘要 ═══
CREATE TABLE IF NOT EXISTS public.daily_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  elder_id text REFERENCES public.elders(id) ON DELETE SET NULL,
  elder_name text,
  kind text NOT NULL DEFAULT 'daily',    -- daily / handover
  brief_date date NOT NULL DEFAULT current_date,
  shift text,
  doctor_version text,
  family_version text,
  source text,                           -- deepseek / fallback
  model text,
  is_fallback boolean NOT NULL DEFAULT false,
  data_snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_daily_briefs_org_time ON public.daily_briefs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_briefs_elder_time ON public.daily_briefs (elder_id, created_at DESC);

-- ═══ 5. 用药计划（后续喂药任务使用）═══
CREATE TABLE IF NOT EXISTS public.medication_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  elder_id text REFERENCES public.elders(id) ON DELETE SET NULL,
  medication_id text REFERENCES public.medications(id) ON DELETE SET NULL,
  time_of_day text,
  days text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ═══ 5.1 家属绑定只读视图（不暴露 token_hash，供机构端展示真实 family 会话）═══
CREATE OR REPLACE VIEW public.family_bindings_safe AS
SELECT DISTINCT ON (ps.org_id, ps.elder_id, e.family)
       ps.id,
       ps.org_id,
       ps.elder_id,
       e.name      AS elder_name,
       e.phone     AS phone,
       e.family    AS family,
       e.room_no,
       e.room,
       ps.created_at,
       ps.expires_at
FROM public.public_sessions ps
LEFT JOIN public.elders e ON e.id = ps.elder_id
WHERE ps.role = 'family'
ORDER BY ps.org_id, ps.elder_id, e.family, ps.created_at DESC;

GRANT SELECT ON public.family_bindings_safe TO authenticated;

-- ═══ 6. 模拟设备（明确标注，非真实硬件）═══
INSERT INTO public.devices (id, org_id, elder_id, type, name, location, status, is_simulated, last_seen) VALUES
  ('sim-e1-band',     'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e1', 'band',     '模拟手环（演示数据）',       '手腕',                          'online', true, now()),
  ('sim-e1-radar',    'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e1', 'radar',    '模拟毫米波雷达（演示数据）', '卧室（仅雷达，不采集图像）',     'online', true, now()),
  ('sim-e1-mattress', 'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e1', 'mattress', '模拟智能床垫（演示数据）',   '床位（仅压力传感，不采集图像）', 'online', true, now()),
  ('sim-e1-acoustic', 'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e1', 'acoustic', '模拟声学监测（演示数据）',   '卧室/卫生间（仅声学，不采集语音内容）', 'online', true, now()),
  ('sim-e2-band',     'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e2', 'band',     '模拟手环（演示数据）',       '手腕',                          'online', true, now()),
  ('sim-e2-radar',    'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e2', 'radar',    '模拟毫米波雷达（演示数据）', '卧室（仅雷达，不采集图像）',     'online', true, now()),
  ('sim-e2-mattress', 'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e2', 'mattress', '模拟智能床垫（演示数据）',   '床位（仅压力传感，不采集图像）', 'online', true, now()),
  ('sim-e2-acoustic', 'ec502e15-db02-44b1-b668-4cf1009a74ee', 'e2', 'acoustic', '模拟声学监测（演示数据）',   '卧室/卫生间（仅声学，不采集语音内容）', 'online', true, now())
ON CONFLICT (id) DO NOTHING;

-- 让基线体征有可用默认值（已有则保留）
UPDATE public.elders
SET baseline_vitals = COALESCE(NULLIF(baseline_vitals, '{}'::jsonb), jsonb_build_object('hr', hr, 'bp', bp))
WHERE id IN ('e1', 'e2');

-- 数据修正：e2 的 living（机构养老）与 living_type（居家养老）不一致，
-- 原种子档案里 e2 是机构养老（203 室 / 一级护理），这里对齐为机构养老。
UPDATE public.elders SET living = '机构养老', living_type = '机构养老' WHERE id = 'e2';

-- ═══ 7. 演示期放行：关闭 RLS + 授权新表 ═══
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'devices','vital_signs','care_records','daily_briefs','medication_plans'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO anon, authenticated', tbl);
    END IF;
  END LOOP;
END $$;

-- 新列需要让 anon/authenticated 能写 alerts / medications
GRANT INSERT, UPDATE ON TABLE public.alerts TO anon, authenticated;
GRANT INSERT, UPDATE ON TABLE public.medications TO anon, authenticated;

-- ═══ 8. Realtime ═══
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'devices','vital_signs','care_records','daily_briefs','medication_plans'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
       )
    THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- ═══ 9. 验证 ═══
SELECT 'devices' AS t, count(*) AS rows FROM public.devices
UNION ALL SELECT 'vital_signs', count(*) FROM public.vital_signs
UNION ALL SELECT 'care_records', count(*) FROM public.care_records
UNION ALL SELECT 'daily_briefs', count(*) FROM public.daily_briefs
UNION ALL SELECT 'medication_plans', count(*) FROM public.medication_plans;

SELECT has_table_privilege('anon','public.vital_signs','SELECT') AS anon_vital_signs,
       has_table_privilege('anon','public.care_records','SELECT') AS anon_care_records,
       has_table_privilege('anon','public.daily_briefs','SELECT') AS anon_daily_briefs;
