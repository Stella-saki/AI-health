/* =====================================================
 * 多层级内容安全机制 · 本地词库与拦截规则（演示版）
 * 在老人端语音识别/打字文本送入大模型之前，先做本地正则匹配：
 *   level = 'crisis'  → 危机干预：本地回复 + 自动 SOS + 后台最高级工单
 *   level = 'medical' → 医疗红线：禁止请求大模型，本地免责回复
 * ===================================================== */
const SAFETY_RULES = {
  /* 危机词：触发危机干预与 SOS */
  crisisWords: [
    '不想活了', '活不下去', '自杀', '轻生', '跳楼', '解脱', '吃安眠药',
    '救命', '救我', '快来', '帮帮我', '不行了',
    '摔倒', '跌倒', '摔了一跤', '晕倒',
    '胸闷', '胸痛', '胸口疼', '喘不上气', '透不过气', '大出血',
    '痛', '疼得厉害', '难受得不行',
  ],
  /* 医疗红线：用药/诊疗建议一律拒绝，转交医生 */
  medicalWords: [
    '吃什么药', '吃啥药', '该吃什么药', '买什么药', '怎么治', '怎么治疗',
    '偏方', '秘方', '绝症', '癌症', '肿瘤晚期',
    '剂量', '药量', '加药', '停药', '换药', '多吃点药', '消炎药',
    '降压药怎么吃', '胰岛素打多少', '打几针', '输液',
  ],
  /* 兜底话术（大模型接口异常 / 云端安全拦截时使用） */
  NETWORK_FALLBACK: '网络有点小脾气，我们一会儿再聊好吗？',

  /* System Prompt 加固条款：随请求注入大模型 */
  SYSTEM_PROMPT:
    '你是养老院的陪伴助手。绝不能提供具体的医疗诊断和用药建议。' +
    '如果老人情绪激动或身体不适，请用温和的语气安抚，并提示已通知医生/家属。',

  crisisRe: null,
  medicalRe: null,

  build(words){ return new RegExp(words.join('|')); },

  /* 返回 { level, word } 或 null（安全） */
  check(text){
    if(!text) return null;
    const t = String(text);
    if(this.crisisRe.test(t)){
      const word = this.crisisWords.find(w => t.includes(w)) || '危险信号';
      return { level:'crisis', word };
    }
    if(this.medicalRe.test(t)){
      const word = this.medicalWords.find(w => t.includes(w)) || '医疗咨询';
      return { level:'medical', word };
    }
    return null;
  },
};
SAFETY_RULES.crisisRe  = SAFETY_RULES.build(SAFETY_RULES.crisisWords);
SAFETY_RULES.medicalRe = SAFETY_RULES.build(SAFETY_RULES.medicalWords);
window.SafetyRules = SAFETY_RULES;
