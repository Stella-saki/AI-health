-- ============================================================
-- 暖阳伴 V4 · 药品管理与服药提醒
-- 目的：社区端维护老人日常药品，老人端按时提醒并打卡，漏服可见
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行（幂等）
-- ============================================================

CREATE TABLE IF NOT EXISTS medications (
  id          text PRIMARY KEY,
  elder_id    text,
  elder_name  text,
  name        text NOT NULL,              -- 药品名
  dosage      text,                       -- 剂量：1片 / 5ml
  freq        text,                       -- 频次：每日3次
  times       text,                       -- 服药时间点，逗号分隔：08:00,12:00,18:00
  stock       integer DEFAULT 0,          -- 库存数量
  unit        text DEFAULT '片',
  note        text,                       -- 备注：饭后服用 / 忌与某药同服
  active      boolean DEFAULT true,       -- 是否在用
  created_at  timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_medications_elder ON medications(elder_id);

ALTER TABLE medications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='medications' AND policyname='Allow anon full medications') THEN
    CREATE POLICY "Allow anon full medications" ON medications FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='medications') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE medications;
    RAISE NOTICE '已加入 Realtime 发布: medications';
  END IF;
END $$;

-- 演示用药种子数据
INSERT INTO medications (id, elder_id, elder_name, name, dosage, freq, times, stock, unit, note, active) VALUES
  ('m1','e1','王建国（王爷爷）','硝苯地平控释片','1片','每日2次','08:00,20:00',24,'片','饭后服用，忌与葡萄柚同服',true),
  ('m2','e1','王建国（王爷爷）','二甲双胍片','1片','每日3次','08:00,12:00,18:00',8,'片','随餐服用，注意监测血糖',true),
  ('m3','e2','李秀兰（李奶奶）','阿司匹林肠溶片','1片','每日1次','08:00',30,'片','早餐后服用',true),
  ('m4','e2','李秀兰（李奶奶）','钙尔奇 D3','1粒','每日1次','20:00',6,'粒','睡前服用，缺药需及时补',true)
ON CONFLICT (id) DO NOTHING;
