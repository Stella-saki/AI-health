-- ============================================================
-- 暖阳伴 V15 — 给 anon / authenticated 补 GRANT 权限
-- （V14 只 DISABLE RLS 但没 GRANT → permission denied）
-- ============================================================

-- ═══ 先诊断 ═══
SELECT 'elders 表' AS t, count(*) FROM elders
UNION ALL SELECT 'volunteers 表', count(*) FROM volunteers
UNION ALL SELECT 'care_tasks 表', count(*) FROM care_tasks
UNION ALL SELECT 'alerts 表', count(*) FROM alerts
UNION ALL SELECT 'medications 表', count(*) FROM medications
UNION ALL SELECT 'emergency_events 表', count(*) FROM emergency_events
UNION ALL SELECT 'work_orders 表', count(*) FROM work_orders
UNION ALL SELECT 'profiles 表', count(*) FROM profiles
UNION ALL SELECT 'orgs 表', count(*) FROM orgs;

-- anon 当前对 elders 的权限
SELECT has_table_privilege('anon', 'elders', 'SELECT') AS anon_select,
       has_table_privilege('anon', 'elders', 'INSERT') AS anon_insert,
       has_table_privilege('anon', 'elders', 'UPDATE') AS anon_update,
       has_table_privilege('anon', 'elders', 'DELETE') AS anon_delete;

-- ═══ PART 1: 确保所有业务表存在（如果 init.sql 没跑过）═══
CREATE TABLE IF NOT EXISTS elders (
  id text PRIMARY KEY,
  name text NOT NULL,
  room text, age integer, gender text DEFAULT '男',
  ability text, history text, allergy text,
  care_level text, community text, address text,
  living_type text DEFAULT '居家养老', living text, room_no text, bed_no text,
  nursing_level text, primary_nurse_id text, doctor_id text,
  admission_date date, baseline_vitals jsonb DEFAULT '{}'::jsonb,
  family text, phone text, responder text,
  hr integer, bp text, status text, mood text,
  alert boolean DEFAULT false, care_sent boolean DEFAULT false,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS volunteers (
  id text PRIMARY KEY, name text, phone text,
  status text DEFAULT 'active', joined_at timestamptz DEFAULT now(),
  org_id uuid REFERENCES orgs(id)
);

CREATE TABLE IF NOT EXISTS alerts (
  id text PRIMARY KEY, elder_id text, elder_name text, room text,
  type text, source text, level text DEFAULT 'critical', status text DEFAULT 'pending',
  text text, code text, ts bigint,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS care_tasks (
  id text PRIMARY KEY, elder_id text, title text, type text,
  status text DEFAULT 'pending', priority text DEFAULT 'normal',
  assignee_id text, assignee_name text,
  scheduled_at timestamptz, completed_at timestamptz,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS medications (
  id text PRIMARY KEY, elder_id text, name text, dosage text,
  frequency text, time_of_day text[], notes text,
  active boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

-- ═══ PART 2: DISABLE RLS + GRANT 全权限给 anon 和 authenticated ═══
DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN VALUES ('elders'), ('volunteers'), ('alerts'), ('care_tasks'),
                    ('medications'), ('emergency_events'), ('work_orders'),
                    ('daily_records'), ('profiles'), ('orgs'), ('care_staff'),
                    ('family_bindings') LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('GRANT ALL ON %I TO anon, authenticated', tbl);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I_id_seq TO anon, authenticated', tbl);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '跳过 %: %', tbl, SQLERRM;
    END;
  END LOOP;
END $$;

-- ═══ PART 3: 种子数据（确保有）═══
INSERT INTO orgs (id, name, code)
VALUES ('ec502e15-db02-44b1-b668-4cf1009a74ee', '默认机构（演示）', 'DEFAULT')
ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, code=EXCLUDED.code;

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

INSERT INTO volunteers (id, name, phone, status, joined_at, org_id) VALUES
  ('v1','张小燕','13800001111','active',now(),'ec502e15-db02-44b1-b668-4cf1009a74ee'),
  ('v2','李大强','13900002222','active',now(),'ec502e15-db02-44b1-b668-4cf1009a74ee'),
  ('v3','王美华','13700003333','active',now(),'ec502e15-db02-44b1-b668-4cf1009a74ee'),
  ('v4','赵志刚','13600004444','idle',   now(),'ec502e15-db02-44b1-b668-4cf1009a74ee'),
  ('v5','陈小玲','13500005555','active',now(),'ec502e15-db02-44b1-b668-4cf1009a74ee')
ON CONFLICT (id) DO NOTHING;

-- ═══ PART 4: 验证 ═══
SELECT 'elders=' || count(*) FROM elders
UNION ALL SELECT 'volunteers=' || count(*) FROM volunteers
UNION ALL SELECT 'anon_can_select_elders=' || has_table_privilege('anon','elders','SELECT');
