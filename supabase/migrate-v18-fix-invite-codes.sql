-- ============================================================
-- 暖阳伴 V18 · 补齐老人档案 + 授权码（演示期）
-- 背景：V15/V16 种子只落了 e1/e2，e3–e12 缺失；
--       且种子 INSERT 未带 invite_code，机构端查不到授权码。
-- 执行位置：Supabase Dashboard → SQL Editor → Run
-- 可重复执行（ON CONFLICT DO NOTHING / UPDATE 幂等）
-- ============================================================

-- ═══ 0. 现状 ═══
SELECT id, name, invite_code FROM public.elders ORDER BY id;

-- ═══ 1. 补齐 e3–e12（带授权码）═══
INSERT INTO public.elders
  (id, name, room, age, gender, ability, history, allergy, care_level, community,
   family, phone, living, responder, hr, bp, status, mood, alert, care_sent,
   org_id, invite_code)
VALUES
  ('e3','张卫东（张爷爷）','105',85,'男','完全自理','慢性支气管炎','磺胺类过敏','二级护理',NULL,
   '张小强（儿子）','13600003344','机构养老','院内护士',84,'132/84','午休中','平稳',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026123'),
  ('e4','赵桂芳（赵奶奶）','208',81,'女','半失能','2型糖尿病、白内障术后','无已知过敏','一级护理',NULL,
   '赵小梅（女儿）','13500007788','机构养老','院内护士',76,'126/80','良好','平静',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026124'),
  ('e5','孙德明（孙爷爷）','112',80,'男','完全自理','高血压、高血脂','无已知过敏','二级护理',NULL,
   '孙小刚（儿子）','13300009911','机构养老','院内护士',92,'140/90','偏高关注','平稳',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026125'),
  ('e6','刘凤英（刘奶奶）','305',77,'女','完全自理','轻度痴呆','无已知过敏','三级护理','和谐社区',
   '刘小丽（女儿）','13700005566','居家养老','家属+网格员',80,'125/78','良好','心情不错',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026126'),
  ('e7','周国强（周爷爷）','115',88,'男','半失能','冠心病、脑梗后遗症','无已知过敏','一级护理',NULL,
   '周小红（女儿）','13100007788','机构养老','院内护士',72,'122/75','稳定','平稳',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026127'),
  ('e8','陈梅芳（陈奶奶）','215',76,'女','完全自理','关节炎','无已知过敏','三级护理','幸福社区',
   '陈小兵（儿子）','13200008899','居家养老','社区网格员',88,'130/82','良好','心情不错',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026128'),
  ('e9','吴建华（吴爷爷）','118',83,'男','完全自理','高血压、前列腺增生','无已知过敏','二级护理',NULL,
   '吴小丽（女儿）','13500009911','机构养老','院内护士',74,'128/80','良好','平稳',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026129'),
  ('e10','郑淑贞（郑奶奶）','308',80,'女','半失能','糖尿病、腰间盘突出','磺胺类过敏','一级护理','温馨社区',
   '郑小龙（儿子）','13400006677','居家养老','家属+网格员',70,'120/72','稳定','平静',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026130'),
  ('e11','黄志远（黄爷爷）','218',86,'男','半失能','慢阻肺、骨质疏松','无已知过敏','一级护理',NULL,
   '黄小红（女儿）','13800004455','机构养老','院内护士',76,'132/85','稳定','平稳',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026131'),
  ('e12','林秀珍（林奶奶）','310',75,'女','完全自理','轻度高血压','无已知过敏','三级护理','花园社区',
   '林小燕（女儿）','13600002233','居家养老','社区网格员',82,'126/78','良好','心情不错',false,false,
   'ec502e15-db02-44b1-b668-4cf1009a74ee','2026132')
ON CONFLICT (id) DO NOTHING;

-- ═══ 2. 兜底：给所有缺授权码的老人补一个（org 序号 + 老人序号）═══
WITH missing AS (
  SELECT id, row_number() OVER (ORDER BY id) AS rn
  FROM public.elders WHERE invite_code IS NULL OR invite_code = ''
)
UPDATE public.elders e
SET invite_code = '2026' || lpad((120 + missing.rn)::text, 3, '0')
FROM missing
WHERE e.id = missing.id;

-- ═══ 3. 确保 e1/e2 的授权码与演示文档一致 ═══
UPDATE public.elders SET invite_code = '2026121' WHERE id = 'e1';
UPDATE public.elders SET invite_code = '2026122' WHERE id = 'e2';

-- ═══ 4. 验证：应返回 12 行，且每行都有 invite_code ═══
SELECT count(*) AS total,
       count(invite_code) AS with_code,
       string_agg(id || '=' || invite_code, ', ' ORDER BY id) AS mapping
FROM public.elders;
