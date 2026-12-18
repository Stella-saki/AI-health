-- ============================================================
-- 暖阳伴 V7 · 机构养老模式（在现有平台上扩展，不另建系统）
-- elders.living_type 区分：居家养老 / 机构养老
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行（幂等）
-- ============================================================

ALTER TABLE elders ADD COLUMN IF NOT EXISTS living_type   text DEFAULT '居家养老';
ALTER TABLE elders ADD COLUMN IF NOT EXISTS room_no       text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS bed_no        text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS nursing_level text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS primary_nurse_id text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS doctor_id     text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS admission_date date;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS baseline_vitals jsonb DEFAULT '{}'::jsonb;

-- 兼容旧数据：把原来的 living / room / care_level 回填到新字段
UPDATE elders SET living_type   = COALESCE(living_type, living, '居家养老') WHERE living_type IS NULL;
UPDATE elders SET room_no       = COALESCE(room_no, room)                  WHERE room_no IS NULL;
UPDATE elders SET nursing_level = COALESCE(nursing_level, care_level)      WHERE nursing_level IS NULL;
UPDATE elders SET baseline_vitals = jsonb_build_object('bp', bp, 'hr', hr)
  WHERE (baseline_vitals IS NULL OR baseline_vitals = '{}'::jsonb) AND (bp IS NOT NULL OR hr IS NOT NULL);

-- 机构员工（责任护士 / 医生）基础表：前端下拉从 Supabase 读取，不在页面写死
CREATE TABLE IF NOT EXISTS care_staff (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  role        text NOT NULL DEFAULT 'nurse',   -- nurse / doctor
  phone       text,
  active      boolean DEFAULT true,
  created_at  timestamptz DEFAULT now()
);

INSERT INTO care_staff (id, name, role, phone) VALUES
  ('n1', '王护士', 'nurse',  '13800000001'),
  ('n2', '李护士', 'nurse',  '13800000002'),
  ('d1', '陈医生', 'doctor', '13900000001'),
  ('d2', '赵医生', 'doctor', '13900000002')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE care_staff ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='care_staff' AND policyname='Allow anon full care_staff') THEN
    CREATE POLICY "Allow anon full care_staff" ON care_staff FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='care_staff') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE care_staff;
    RAISE NOTICE '已加入 Realtime 发布: care_staff';
  END IF;
END $$;
