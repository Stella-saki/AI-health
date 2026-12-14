-- ============================================================
-- 暖阳伴 V5 · 应急处置全链路
-- 报警 → 通知 120 → 就近调度志愿者 → 视频远程指导 → 事件归档
-- 执行方式：Supabase Dashboard → SQL Editor → 全选运行（幂等）
-- ============================================================

CREATE TABLE IF NOT EXISTS emergency_events (
  id              text PRIMARY KEY,
  alert_id        text,                       -- 关联 alerts.id
  elder_id        text,
  elder_name      text,
  type            text DEFAULT 'sos',         -- sos / fall / immobile / voice / band
  trigger_text    text,                       -- 事件描述（老人主诉 / 触发方式）
  address         text,                       -- 老人地址（便于 120 与志愿者上门）
  contact         text,                       -- 联系电话
  status          text DEFAULT 'reported',    -- reported / dispatched / video / closed
  called_120      boolean DEFAULT false,      -- 是否已通知 120
  ambulance_no    text,                       -- 急救单号
  volunteer_id    text,
  volunteer_name   text,
  video_room      text,                       -- 视频指导房间号（非空即进行中）
  timeline        jsonb DEFAULT '[]'::jsonb,   -- [{ts,text,by}] 处置时间线
  created_at      timestamptz DEFAULT now(),
  updated_at      timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_elder  ON emergency_events(elder_id);
CREATE INDEX IF NOT EXISTS idx_emergency_status ON emergency_events(status);

ALTER TABLE emergency_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='emergency_events' AND policyname='Allow anon full emergency_events') THEN
    CREATE POLICY "Allow anon full emergency_events" ON emergency_events FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='emergency_events') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE emergency_events;
    RAISE NOTICE '已加入 Realtime 发布: emergency_events';
  END IF;
END $$;
