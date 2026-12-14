-- ============================================================
-- 暖阳伴 V3 · 志愿者主线迁移
-- 目的：补齐「志愿者档案 → 按人派单 → 服务记录回传 → 收益结算」
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行（幂等，可重复执行）
-- ============================================================

-- ---------- 1. 志愿者档案 ----------
CREATE TABLE IF NOT EXISTS volunteers (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  phone         text,
  skills        text,                        -- 技能标签，逗号分隔：陪聊,代购,陪医,运动陪伴
  community     text,                        -- 所属社区
  status        text DEFAULT 'active',        -- active 在岗 / pending 待审核 / off 休息
  rating        numeric DEFAULT 5.0,
  total_orders  integer DEFAULT 0,
  joined_at     timestamptz DEFAULT now()
);

-- ---------- 2. 收益工单（结算单）----------
CREATE TABLE IF NOT EXISTS work_orders (
  id              text PRIMARY KEY,
  volunteer_id    text,
  volunteer_name  text,
  task_id         text,
  elder_name      text,
  service_type    text,                      -- 陪聊 / 代购 / 陪医 / 运动陪伴 / 应急处置
  duration_min    integer DEFAULT 0,
  unit_price      numeric DEFAULT 30,        -- 元/小时
  subsidy         numeric DEFAULT 10,        -- 交通补贴
  amount          numeric DEFAULT 0,         -- 合计 = 单价×时长/60 + 补贴
  status          text DEFAULT 'unsettled',  -- unsettled 待结算 / settled 已结算
  period          text,                      -- 结算周期：2026-12
  created_at      timestamptz DEFAULT now()
);

-- ---------- 3. care_tasks 补充志愿者相关字段 ----------
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS elder_name      text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS volunteer_id    text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS volunteer_name  text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS address         text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS contact         text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS note            text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS service_type    text;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS accepted_at     timestamptz;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS record_content  text;    -- 志愿者服务记录（文字）
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS record_photos   text;    -- 照片 URL，逗号分隔
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS duration_min    integer;
ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS exception       text;    -- 异常上报内容

CREATE INDEX IF NOT EXISTS idx_care_tasks_volunteer ON care_tasks(volunteer_id);
CREATE INDEX IF NOT EXISTS idx_work_orders_volunteer ON work_orders(volunteer_id);
CREATE INDEX IF NOT EXISTS idx_work_orders_period ON work_orders(period);

-- ---------- 4. 开启 RLS（演示环境：匿名全权限）----------
ALTER TABLE volunteers  ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_orders ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='volunteers' AND policyname='Allow anon full volunteers') THEN
    CREATE POLICY "Allow anon full volunteers" ON volunteers FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='work_orders' AND policyname='Allow anon full work_orders') THEN
    CREATE POLICY "Allow anon full work_orders" ON work_orders FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- ---------- 5. 加入 Realtime 发布（幂等）----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['alerts','elders','daily_records','care_tasks','volunteers','work_orders'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                   WHERE pubname='supabase_realtime' AND tablename=t) THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE ' || t;
      RAISE NOTICE '已加入 Realtime 发布: %', t;
    ELSE
      RAISE NOTICE '已在发布中: %', t;
    END IF;
  END LOOP;
END $$;

-- ---------- 6. 演示志愿者种子数据 ----------
INSERT INTO volunteers (id, name, phone, skills, community, status, rating, total_orders) VALUES
  ('v1','张丽','13911110001','陪聊,代购,运动陪伴','阳光社区','active',4.9,38),
  ('v2','李文博','13911110002','陪医,代购','阳光社区','active',4.8,25),
  ('v3','王秀梅','13911110003','陪聊,助浴','阳光社区','active',5.0,52),
  ('v4','陈昊','13911110004','运动陪伴,应急处置','阳光社区','off',4.7,17)
ON CONFLICT (id) DO NOTHING;
