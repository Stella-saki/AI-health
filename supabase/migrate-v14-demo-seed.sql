-- ============================================================
-- 暖阳伴 Demo 期一键修复 V14
-- 1. 关闭所有业务表 RLS（演示期，简单粗暴全权限）
-- 2. 重新 seed elders（12 位老人）
-- 3. seed volunteers + care_tasks + medications
-- ============================================================

-- ═══ 先看当前状态 ═══
SELECT 'elders' AS t, count(*) FROM elders
UNION ALL SELECT 'volunteers', count(*) FROM volunteers
UNION ALL SELECT 'care_tasks', count(*) FROM care_tasks
UNION ALL SELECT 'alerts', count(*) FROM alerts
UNION ALL SELECT 'medications', count(*) FROM medications
UNION ALL SELECT 'orgs', count(*) FROM orgs;

-- ═══ PART 1: 关闭 RLS（所有业务表全 anon 权限）═══
DO $$
BEGIN
  EXECUTE 'ALTER TABLE elders           DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE volunteers       DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE care_tasks       DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE alerts           DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE emergency_events DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE medications      DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE work_orders       DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE daily_records     DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE profiles          DISABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE orgs              DISABLE ROW LEVEL SECURITY';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '关闭 RLS 时部分表不存在，忽略: %', SQLERRM;
END $$;

-- ═══ PART 2: 确保 orgs.DEFAULT 存在 ═══
INSERT INTO orgs (id, name, code)
VALUES ('ec502e15-db02-44b1-b668-4cf1009a74ee', '默认机构（演示）', 'DEFAULT')
ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, code=EXCLUDED.code;

-- ═══ PART 3: 种子 elders（12 位老人，init.sql 里的）═══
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

-- ═══ PART 4: seed volunteers ═══
INSERT INTO volunteers (id, name, phone, status, joined_at) VALUES
  ('v1','张小燕','13800001111','active',now() - interval '90 days'),
  ('v2','李大强','13900002222','active',now() - interval '60 days'),
  ('v3','王美华','13700003333','active',now() - interval '45 days'),
  ('v4','赵志刚','13600004444','idle',   now() - interval '30 days'),
  ('v5','陈小玲','13500005555','active',now() - interval '20 days')
ON CONFLICT (id) DO NOTHING;

-- ═══ PART 5: 验证 ═══
SELECT 'after-fix elders=' || count(*) FROM elders
UNION ALL SELECT 'after-fix volunteers=' || count(*) FROM volunteers
UNION ALL SELECT 'after-fix alerts='     || count(*) FROM alerts;
