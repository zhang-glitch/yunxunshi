const api = require('../../services/poetry');
const ugc = require('../../services/contribution');
const store = require('../../utils/store');
const userdata = require('../../services/userdata');
const fmt = require('../../utils/format');

/** 把预览里编辑过的文本还原成对应类型的 payload */
function textToPayload(item) {
  const t = (item.text || '').trim();
  if (item.type === 'array') {
    return t.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 20);
  }
  if (item.type === 'places') {
    return t.split('\n').map((line) => {
      const parts = line.split(/[|｜]/).map((s) => s.trim());
      return parts[0] ? {
        name: parts[0], city: parts[1] || '', desc: parts[2] || '', longitude: null, latitude: null
      } : null;
    }).filter(Boolean).slice(0, 10);
  }
  return t;
}

function payloadToText(payload, type) {
  if (payload === null || payload === undefined) return '';
  if (type === 'array') return (Array.isArray(payload) ? payload : [payload]).join('\n');
  if (type === 'places') {
    return (Array.isArray(payload) ? payload : []).map((p) => [p.name, p.city, p.desc].filter(Boolean).join(' | ')).join('\n');
  }
  return String(payload);
}

Page({
  data: {
    poemId: '',
    poem: null,
    headerSub: '',       // 页头「诗名 · 作者」，JS 归一化，兼容浏览历史快照与完整诗两种形状
    activeSection: 'translation',
    activeSectionLabel: '译文',
    sectionOptions: [],
    sections: [],
    step: 'prompt',        // prompt | paste | preview | manual
    prompt: '',
    answer: '',
    warnings: [],
    items: [],
    parseError: '',
    manualSection: 'translation',
    manualSectionLabel: '译文',
    manualPlaceholder: '',
    manualLimit: '',
    manualText: '',
    // 意象标签不能单独补充：手动表单里它作为「创作背景」的附属输入，不进下拉选项
    manualTags: '',
    manualTagsPlaceholder: '',
    pickerShow: false,      // 自定义「补充项目」弹层
    tempSectionIndex: 0,    // 弹层内临时选中项（点确定才生效）
    submitting: false
  },

  onLoad(options) {
    const poemId = (options && options.poemId) || '';
    const rawRequested = (options && options.section) || 'translation';
    // tags 已并入创作背景，从旧入口进来也归一到 intro
    const requested = rawRequested === 'tags' ? 'intro' : rawRequested;
    // 手动下拉不提供「意象标签」：标签只能与背景一起提交
    const sections = ugc.SECTIONS.filter((s) => s.key !== 'tags').map((s) => ({
      key: s.key, label: s.label, type: s.type, placeholder: s.placeholder, limitText: s.limitText
    }));
    const active = sections.find((s) => s.key === requested) || sections[0];
    const tagsMeta = ugc.SECTIONS.find((s) => s.key === 'tags');
    this.setData({
      poemId,
      activeSection: active.key,
      activeSectionLabel: active.label,
      sections,
      sectionOptions: sections.map((s) => s.label),
      manualSection: active.key,
      manualSectionLabel: active.label,
      manualPlaceholder: active.placeholder || '',
      manualLimit: active.limitText || '',
      manualTagsPlaceholder: tagsMeta ? tagsMeta.placeholder || '' : ''
    });
    this.loadPoem(poemId);
  },

  onUnload() {
    // 提交后 toast 期间若用户已自行返回，清掉定时返回，避免多退一页
    if (this._backTimer) { clearTimeout(this._backTimer); this._backTimer = null; }
  },

  async loadPoem(poemId) {
    // 先渲染后增强：详情页进入时通常已写入浏览历史，同步命中就零请求；
    // 冷启动镜像未就绪时不再 await ready() 空等，直接用 getPoemById 按 id 取，
    // 与登录/镜像加载并行，避免后端一抖整页卡住。
    const history = userdata.getHistory();
    let poem = history.find((p) => String(p.poemId || p.id) === String(poemId));
    if (!poem && poemId) {
      try { poem = await api.getPoemById(poemId); } catch (e) {}
    }
    if (!poem) {
      wx.showToast({ title: '未找到该诗，请从详情页进入', icon: 'none' });
      return;
    }
    const app = getApp();
    const shared = app && app.globalData && app.globalData.poemOfficial
      ? app.globalData.poemOfficial[String(poemId)] : null;
    // 优先复用详情页算好的官方基准（含本地注解库 / 本地诗人小传兜底），
    // 否则按同一套规则重建；intro（创作背景）此前漏了，这里补上
    const official = shared || {
      translation: poem.translation || '',
      appreciation: poem.appreciation || '',
      annotation: poem.annotation || [],
      place: poem.places || [],
      authorBio: (poem.authorDetail && poem.authorDetail.bio) || '',
      tags: poem.tags || [],
      intro: poem.intro || ''
    };
    // 页头副标题：诗源有两种形状——浏览历史快照 {poemTitle, authorName, dynasty}，
    // 接口/详情 {title, author:{name}}。统一在这里取好，WXML 不再直接链式读字段。
    // 字段可能是字符串，也可能是作者档案对象（浏览历史快照里 authorName 偶尔被写成对象）；
    // 直接 join 对象会得到 "[object Object]"，这里统一降成字符串再拼接。
    const asText = (v) => (v && typeof v === 'object' ? (v.name || '') : (v || ''));
    const title = asText(poem.poemTitle || poem.title);
    const author = asText(poem.authorName || (poem.author && poem.author.name));
    const dynasty = asText(poem.dynasty);
    const headerSub = [title, dynasty, author].filter(Boolean).join(' · ');
    this.setData({ poem, headerSub, prompt: ugc.buildPrompt(poem, official) });
  },

  /** 第一步：复制提示词 */
  copyPrompt() {
    if (!this.data.prompt) {
      wx.showToast({ title: '提示词还在生成，请稍候', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: this.data.prompt,
      success: () => wx.showToast({ title: '已复制，去 AI 对话粘贴提问', icon: 'none', duration: 2200 }),
      fail: () => wx.showToast({ title: '复制失败，可长按文本手动复制', icon: 'none' })
    });
  },

  /** 第二步：一键把 AI 回答从剪贴板取回来，省去长按输入框粘贴 */
  pasteFromClipboard() {
    wx.getClipboardData({
      success: (res) => {
        const t = (res && res.data) || '';
        if (!t.trim()) { wx.showToast({ title: '剪贴板是空的', icon: 'none' }); return; }
        this.setData({ answer: t, parseError: '' });
        wx.showToast({ title: '已粘贴，点「解析回填」', icon: 'none' });
      },
      fail: () => wx.showToast({ title: '读取失败，请长按输入框粘贴', icon: 'none' })
    });
  },

  goPaste() { this.setData({ step: 'paste' }); },
  goPrompt() { this.setData({ step: 'prompt' }); },
  onAnswerInput(e) { this.setData({ answer: e.detail.value }); },

  /** 第二步：解析粘贴内容 */
  parseAnswer() {
    const r = ugc.parseAiAnswer(this.data.answer);
    if (!r.ok) {
      this.setData({ parseError: r.reason, warnings: [] });
      wx.showToast({ title: '未识别到 JSON，可改用手动填写', icon: 'none' });
      return;
    }
    const items = [];
    r.filled.forEach((key) => {
      const meta = ugc.SECTIONS.find((s) => s.key === key);
      if (!meta) return;
      items.push({
        key, label: meta.label, type: meta.type,
        text: payloadToText(r.data[key], meta.type),
        checked: true
      });
    });
    if (!items.length) {
      this.setData({ parseError: 'JSON 里没有可提交的字段内容', warnings: r.warnings });
      return;
    }
    this.setData({
      step: 'preview', items, warnings: r.warnings || [], parseError: ''
    });
  },

  toggleItem(e) {
    const key = e.currentTarget.dataset.key;
    const items = this.data.items.map((it) => it.key === key ? Object.assign({}, it, { checked: !it.checked }) : it);
    this.setData({ items });
  },

  onItemInput(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (isNaN(idx) || !this.data.items[idx]) return;
    // 只 setData 单个路径：整表重渲染会让正在输入的 textarea 失焦、光标跳到末尾
    const patch = {};
    patch['items[' + idx + '].text'] = e.detail.value;
    this.setData(patch);
  },

  /** 提交成功后的统一收尾：toast + 延时返回，且只返回一次。
   *  降级期提交只落在本地、后续会自动补交，不能告诉用户「已提交」让他以为已经入库。 */
  afterSubmit(pending) {
    this._submitted = true;
    wx.showToast({
      title: pending ? '内容已保留，联网后自动提交' : '已提交，感谢补充',
      icon: pending ? 'none' : 'success', duration: 2200
    });
    if (this._backTimer) clearTimeout(this._backTimer);
    this._backTimer = setTimeout(() => {
      this._backTimer = null;
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) });
    }, 800);
  },

  /** 第三步：提交勾选的字段（按 section 拆条） */
  async submit() {
    if (this.data.submitting || this._submitted) return;
    const checked = this.data.items.filter((it) => it.checked && (it.text || '').trim());
    if (!checked.length) {
      wx.showToast({ title: '请至少勾选并填写一项', icon: 'none' });
      return;
    }
    const data = {};
    checked.forEach((it) => { data[it.key] = textToPayload(it); });
    this.setData({ submitting: true });
    try {
      const r = await ugc.submit({
        poemId: this.data.poemId,
        poemTitle: (this.data.poem && this.data.poem.title) || '',
        data,
        selected: Object.keys(data),
        source: 'ai-paste'
      });
      this.afterSubmit(ugc.wasPendingSync(r));
    } catch (e) {
      // 格式校验错误可能有多条，用弹窗完整展示，toast 会截断
      wx.showModal({ title: '提交失败', content: fmt.friendlyError(e), showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  },

  /** 兜底：AI 输出无法解析时手动填写 */
  goManual() {
    const s = this.data.sections.find((x) => x.key === this.data.activeSection) || this.data.sections[0];
    this.setData({
      step: 'manual', manualSection: s.key, manualSectionLabel: s.label,
      manualPlaceholder: s.placeholder || '', manualLimit: s.limitText || '', manualTags: ''
    });
  },
  /** 打开「补充项目」弹层：临时选中项初始化为当前项，点确定才生效 */
  openPicker() {
    const idx = this.data.sections.findIndex((s) => s.key === this.data.manualSection);
    this.setData({ pickerShow: true, tempSectionIndex: idx < 0 ? 0 : idx });
  },
  closePicker() { this.setData({ pickerShow: false }); },
  onPickSection(e) {
    const i = Number(e.currentTarget.dataset.index);
    if (!isNaN(i)) this.setData({ tempSectionIndex: i });
  },
  confirmPicker() {
    const s = this.data.sections[this.data.tempSectionIndex];
    if (!s) { this.setData({ pickerShow: false }); return; }
    // 切换类型时清空旧内容，避免把译文当成注释提交（格式会不一致）
    this.setData({
      manualSection: s.key, manualSectionLabel: s.label,
      manualPlaceholder: s.placeholder || '', manualLimit: s.limitText || '',
      manualText: '', manualTags: '', pickerShow: false
    });
  },
  // 弹层打开时挡住背景页滚动穿透
  noop() {},
  onManualInput(e) { this.setData({ manualText: e.detail.value }); },
  onManualTagsInput(e) { this.setData({ manualTags: e.detail.value }); },

  async submitManual() {
    if (this.data.submitting || this._submitted) return;
    const t = (this.data.manualText || '').trim();
    if (!t) {
      wx.showToast({
        title: this.data.manualSection === 'intro' ? '请先填写创作背景，意象标签不能单独补充' : '请先填写内容',
        icon: 'none'
      });
      return;
    }
    const meta = ugc.SECTIONS.find((s) => s.key === this.data.manualSection);
    const payload = textToPayload({ type: meta.type, text: t });
    if (Array.isArray(payload) && !payload.length) {
      wx.showToast({ title: '内容格式不正确', icon: 'none' }); return;
    }
    const data = {};
    data[this.data.manualSection] = payload;
    // 创作背景下方填的标签作为同批记录一起提交；只填标签不填背景上面已拦截
    if (this.data.manualSection === 'intro' && (this.data.manualTags || '').trim()) {
      const tags = textToPayload({ type: 'array', text: this.data.manualTags });
      if (tags.length) data.tags = tags;
    }
    // 提交前用与后端同一套规则校验：避免格式/超长错误等到服务端才弹窗。
    // AI 回填路径走 buildItems 已有校验，手动路径此前漏了，这里补齐。
    const errors = [];
    Object.keys(data).forEach((k) => {
      const errs = ugc.validateSectionPayload(k, data[k]);
      (errs || []).forEach((x) => errors.push(x));
    });
    if (errors.length) {
      wx.showModal({ title: '内容需要修改', content: errors.slice(0, 3).join('\n'), showCancel: false });
      return;
    }
    this.setData({ submitting: true });
    try {
      const r = await ugc.submit({
        poemId: this.data.poemId,
        poemTitle: (this.data.poem && this.data.poem.title) || '',
        data,
        selected: Object.keys(data),
        source: 'manual'
      });
      this.afterSubmit(ugc.wasPendingSync(r));
    } catch (e) {
      wx.showModal({ title: '提交失败', content: fmt.friendlyError(e), showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  }
});
