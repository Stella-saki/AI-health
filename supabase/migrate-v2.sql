/* ============================================================
 * 暖阳伴 · Supabase schema 增量升级脚本（V2）
 * 使用方法：Supabase Dashboard → SQL Editor → New query → 粘贴 → Run
 * 此脚本基于已存在的 V1 表结构增量升级，不会丢失现有数据
 * ============================================================ */

-- ============================================================
-- 1. elders 表：补齐缺失列（invite_code / caregiver / gender）
-- ============================================================
ALTER TABLE elders ADD COLUMN IF NOT EXISTS invite_code text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS caregiver text;
ALTER TABLE elders ADD COLUMN IF NOT EXISTS exit_date date;    -- 出院日期（办理出院）
ALTER TABLE elders ADD COLUMN IF NOT EXISTS status_text text;  -- 扩展状态字段

-- 为 invite_code 建唯一索引（授权码不可重复）
CREATE UNIQUE INDEX IF NOT EXISTS idx_elders_invite_code ON elders(invite_code) WHERE invite_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_elders_phone ON elders(phone);

-- 给现有老人生成授权码（格式：YYYYMM + 3位序号）
UPDATE elders SET invite_code = COALESCE(invite_code, to_char(created_at, 'YYYYMM') || substr(id, 2)) WHERE invite_code IS NULL;

-- ============================================================
-- 2. daily_records 表：老人日常记录（打卡/睡眠/饮食/用药/健康）
-- ============================================================
CREATE TABLE IF NOT EXISTS daily_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  elder_id text REFERENCES elders(id) ON DELETE CASCADE NOT NULL,
  type text NOT NULL,              -- checkin/sleep/meal/medication/health/brief
  title text,
  content text,
  value numeric,                   -- 数值型记录（如睡眠时长/心率）
  unit text,
  record_date date DEFAULT CURRENT_DATE,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_daily_records_elder_date ON daily_records(elder_id, record_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_records_type ON daily_records(type);

-- ============================================================
-- 3. care_tasks 表：护理任务（交接班 / PDA 打卡）
-- ============================================================
CREATE TABLE IF NOT EXISTS care_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  elder_id text REFERENCES elders(id) ON DELETE SET NULL,
  type text NOT NULL,              -- morning_check/evening_check/medication/briefing/custom
  title text,
  content text,
  status text DEFAULT 'pending',   -- pending/done/skipped
  assignee text,
  completed_by text,
  completed_at timestamptz,
  shift text,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_care_tasks_elder ON care_tasks(elder_id);
CREATE INDEX IF NOT EXISTS idx_care_tasks_status ON care_tasks(status);

-- ============================================================
-- 4. 开启 Realtime（3 张新表 + 已有的 alerts/elders）
-- ============================================================
ALTER PUBLICATION supabase_realtime ADD TABLE daily_records;
ALTER PUBLICATION supabase_realtime ADD TABLE care_tasks;

-- ============================================================
-- 5. RLS：所有新表允许匿名读写（演示用）
-- ============================================================
ALTER TABLE daily_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon full daily_records" ON daily_records;
DROP POLICY IF EXISTS "Allow anon full care_tasks" ON care_tasks;
CREATE POLICY "Allow anon full daily_records" ON daily_records FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow anon full care_tasks" ON care_tasks FOR ALL USING (true) WITH CHECK (true);
