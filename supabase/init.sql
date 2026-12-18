/* ============================================================
 * 暖阳伴 · Supabase 数据库初始化脚本
 * 使用方法：Supabase Dashboard → SQL Editor → New query → 粘贴全部 → Run
 * 执行顺序：先 run 1，再 run 2，最后 run 3（或一次性全选 Run）
 * ============================================================ */

-- ============================================================
-- 1. elders 表：老人档案（12 位模拟数据）
-- ============================================================
CREATE TABLE IF NOT EXISTS elders (
  id text PRIMARY KEY,
  name text NOT NULL,
  room text,
  age integer,
  gender text DEFAULT '男',
  ability text,
  history text,
  allergy text,
  care_level text,
  community text,
  address text,
  living_type text DEFAULT '居家养老',
  room_no text,
  bed_no text,
  nursing_level text,
  primary_nurse_id text,
  doctor_id text,
  admission_date date,
  baseline_vitals jsonb DEFAULT '{}'::jsonb,
  family text,
  phone text,
  living text,
  responder text,
  hr integer,
  bp text,
  status text,
  mood text,
  alert boolean DEFAULT false,
  care_sent boolean DEFAULT false,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- ============================================================
-- 2. alerts 表：统一告警（老人主动呼救 + 边缘网关设备检测）
-- ============================================================
CREATE TABLE IF NOT EXISTS alerts (
  id text PRIMARY KEY,
  elder_id text REFERENCES elders(id) ON DELETE SET NULL,
  elder_name text,
  room text,
  type text NOT NULL,              -- emergency/fall/leave_bed/vital_sign/health/order/...
  source text,                     -- button/voice/watch/band/radar/system/...
  level text DEFAULT 'critical',   -- critical/important/info
  status text DEFAULT 'pending',    -- pending/handling/resolved/false_alarm
  text text,
  code text,
  ts bigint,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 索引：加速按老人和状态查询
CREATE INDEX IF NOT EXISTS idx_alerts_elder_id ON alerts(elder_id);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status);
CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts(created_at DESC);

-- ============================================================
-- 3. 开启 Realtime + RLS（演示用：匿名全权限）
-- ============================================================
-- 把 alerts 和 elders 加入 Realtime 发布
ALTER PUBLICATION supabase_realtime ADD TABLE alerts;
ALTER PUBLICATION supabase_realtime ADD TABLE elders;

-- 简单 RLS：允许匿名读写（演示项目，生产环境需细化策略）
ALTER TABLE elders ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon full elders" ON elders;
DROP POLICY IF EXISTS "Allow anon full alerts" ON alerts;
CREATE POLICY "Allow anon full elders" ON elders FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow anon full alerts" ON alerts FOR ALL USING (true) WITH CHECK (true);

-- ============================================================
-- 4. 种子数据：12 位老人档案（与 admin.html 的 SEED_ELDER 对齐）
-- ============================================================
INSERT INTO elders (id, name, room, age, gender, ability, history, allergy, care_level, community, family, phone, living, responder, hr, bp, status, mood, alert, care_sent) VALUES
  ('e1', '王建国（王爷爷）', '301', 82, '男', '完全自理', '高血压、2型糖尿病', '青霉素过敏', '二级护理', '阳光社区', '王小某（儿子）', '13800005678', '居家养老', '社区网格员', 115, '138/86', '心率异常', '焦躁不安', true, false),
  ('e2', '李秀兰（李奶奶）', '203', 79, '女', '半失能', '冠心病、骨质疏松', '无已知过敏', '一级护理', '', '李小红（女儿）', '13900002211', '机构养老', '院内护士', 78, '128/82', '良好', '心情不错', false, false),
  ('e3', '张卫东（张爷爷）', '105', 85, '男', '完全自理', '慢性支气管炎', '磺胺类过敏', '二级护理', '', '张小强（儿子）', '13600003344', '机构养老', '院内护士', 84, '132/84', '午休中', '平稳', false, false),
  ('e4', '赵桂芳（赵奶奶）', '208', 81, '女', '半失能', '2型糖尿病、白内障术后', '无已知过敏', '一级护理', '', '赵小梅（女儿）', '13500007788', '机构养老', '院内护士', 76, '126/80', '良好', '平静', false, false),
  ('e5', '孙德明（孙爷爷）', '112', 80, '男', '完全自理', '高血压、高血脂', '无已知过敏', '二级护理', '', '孙小刚（儿子）', '13300009911', '机构养老', '院内护士', 92, '140/90', '偏高关注', '平稳', false, false),
  ('e6', '刘凤英（刘奶奶）', '305', 77, '女', '完全自理', '轻度痴呆', '无已知过敏', '三级护理', '和谐社区', '刘小丽（女儿）', '13700005566', '居家养老', '家属+网格员', 80, '125/78', '良好', '心情不错', false, false),
  ('e7', '周国强（周爷爷）', '115', 88, '男', '半失能', '冠心病、脑梗后遗症', '无已知过敏', '一级护理', '', '周小红（女儿）', '13100007788', '机构养老', '院内护士', 72, '122/75', '稳定', '平稳', false, false),
  ('e8', '陈梅芳（陈奶奶）', '215', 76, '女', '完全自理', '关节炎', '无已知过敏', '三级护理', '幸福社区', '陈小兵（儿子）', '13200008899', '居家养老', '社区网格员', 88, '130/82', '良好', '心情不错', false, false),
  ('e9', '吴建华（吴爷爷）', '118', 83, '男', '完全自理', '高血压、前列腺增生', '无已知过敏', '二级护理', '', '吴小丽（女儿）', '13500009911', '机构养老', '院内护士', 74, '128/80', '良好', '平稳', false, false),
  ('e10', '郑淑贞（郑奶奶）', '308', 80, '女', '半失能', '糖尿病、腰间盘突出', '磺胺类过敏', '一级护理', '温馨社区', '郑小龙（儿子）', '13400006677', '居家养老', '家属+网格员', 70, '120/72', '稳定', '平静', false, false),
  ('e11', '黄志远（黄爷爷）', '218', 86, '男', '半失能', '慢阻肺、骨质疏松', '无已知过敏', '一级护理', '', '黄小红（女儿）', '13800004455', '机构养老', '院内护士', 76, '132/85', '稳定', '平稳', false, false),
  ('e12', '林秀珍（林奶奶）', '310', 75, '女', '完全自理', '轻度高血压', '无已知过敏', '三级护理', '花园社区', '林小燕（女儿）', '13600002233', '居家养老', '社区网格员', 82, '126/78', '良好', '心情不错', false, false)
ON CONFLICT (id) DO NOTHING;
