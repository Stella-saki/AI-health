-- ============================================================
-- 暖阳伴 V8 · 多机构隔离地基（P1）
-- 前置：先执行 migrate-v7-institution.sql（机构养老字段 + care_staff 表）
-- 内容：orgs / profiles 新表 + 9 张业务表加 org_id + 存量数据回填默认机构
-- 特性：纯增量、幂等、不删除任何数据；RLS 收紧在 P4 另行处理
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行
-- ============================================================

-- 1. 机构表
CREATE TABLE IF NOT EXISTS orgs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  code       text UNIQUE,
  contact    text,
  created_at timestamptz DEFAULT now()
);

-- 2. 员工档案（与 Supabase Auth 用户对应，P3 启用登录后使用）
CREATE TABLE IF NOT EXISTS profiles (
  id         uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id     uuid REFERENCES orgs(id),
  role       text NOT NULL DEFAULT 'nurse',   -- admin / nurse / doctor
  name       text,
  phone      text,
  created_at timestamptz DEFAULT now()
);

-- 3. 业务表统一加 org_id（ elders / alerts / daily_records / care_tasks /
--    volunteers / work_orders / medications / emergency_events / care_staff ）
ALTER TABLE elders           ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE alerts           ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE daily_records    ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE care_tasks       ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE volunteers       ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE work_orders      ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE medications      ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE emergency_events ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);
ALTER TABLE care_staff       ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id);

-- 4. 索引
CREATE INDEX IF NOT EXISTS idx_elders_org           ON elders(org_id);
CREATE INDEX IF NOT EXISTS idx_alerts_org           ON alerts(org_id);
CREATE INDEX IF NOT EXISTS idx_daily_records_org    ON daily_records(org_id);
CREATE INDEX IF NOT EXISTS idx_care_tasks_org       ON care_tasks(org_id);
CREATE INDEX IF NOT EXISTS idx_volunteers_org       ON volunteers(org_id);
CREATE INDEX IF NOT EXISTS idx_work_orders_org      ON work_orders(org_id);
CREATE INDEX IF NOT EXISTS idx_medications_org      ON medications(org_id);
CREATE INDEX IF NOT EXISTS idx_emergency_events_org ON emergency_events(org_id);
CREATE INDEX IF NOT EXISTS idx_care_staff_org       ON care_staff(org_id);
CREATE INDEX IF NOT EXISTS idx_profiles_org         ON profiles(org_id);

-- 5. 存量数据回填「默认机构」（只填空值，可重复执行）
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

-- 6. 新表临时权限：与现阶段其他表一致（anon 全开），P4 统一收紧
ALTER TABLE orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='orgs' AND policyname='Allow anon full orgs') THEN
    CREATE POLICY "Allow anon full orgs" ON orgs FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='profiles' AND policyname='Allow anon full profiles') THEN
    CREATE POLICY "Allow anon full profiles" ON profiles FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- 7. Realtime 发布（与其他表保持一致）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='orgs') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE orgs;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='profiles') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE profiles;
  END IF;
END $$;
