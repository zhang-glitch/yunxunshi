/**
 * 朝代时间轴：一条横线串起按时间排列的朝代，每个朝代一个节点。
 * - 筛选模式（默认）：active 的朝代实心朱砂，其余空心淡墨；点节点 trigger pick。
 * - 足迹模式（footprint=true）：节点按 count 相对大小分三档（lvl1~3），有量的实心、0 首空心。
 * 诗册页（朝代筛选）、我的页（朝代足迹）、诗人弹层（按朝代筛诗人）三处共用。
 */
Component({
  options: { addGlobalClass: true },
  properties: {
    items: { type: Array, value: [] },      // [{ name, countText?, count? }]，需已按时间排好
    active: { type: String, value: '' },     // 当前选中朝代名；'' 表示无选中
    footprint: { type: Boolean, value: false },
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' }
  },
  data: { rows: [], scrollLeft: 0 },
  observers: {
    'items, footprint, active'(items, footprint, active) {
      const list = items || [];
      const max = list.reduce((m, it) => Math.max(m, Number(it && it.count) || 0), 0);
      let intoIdx = -1;
      const rows = list.map((it, idx) => {
        const count = Number(it && it.count) || 0;
        let lvl = 0;
        if (footprint && max > 0 && count > 0) {
          const r = count / max;
          lvl = r >= 0.6 ? 3 : (r >= 0.3 ? 2 : 1);
        }
        if (active && it && it.name === active) intoIdx = idx;
        return Object.assign({}, it, { count, lvl });
      });
      this.setData({ rows }, () => {
        if (intoIdx >= 0) this.centerOn(intoIdx);
      });
    }
  },
  methods: {
    /**
     * 把选中节点滚到可视区正中。不用 scroll-into-view：它要求目标节点已挂载且 id 变化，
     * 真机上「清空 → 延时再设 id」经常滚不动（选中「明」轴却停在「秦—隋」）。
     * 这里等本轮渲染完成后按真实布局算 scroll-left，确定性的。
     */
    centerOn(idx) {
      const q = this.createSelectorQuery();
      q.select('.tl-scroll').boundingClientRect();
      q.select('.tl-scroll').scrollOffset();
      q.select('#tl-' + idx).boundingClientRect();
      q.exec((res) => {
        const sv = res && res[0];
        const so = res && res[1];
        const it = res && res[2];
        if (!sv || !it) return;
        const cur = (so && so.scrollLeft) || 0;
        const left = cur + (it.left - sv.left) - (sv.width - it.width) / 2;
        this.setData({ scrollLeft: Math.max(0, Math.round(left)) });
      });
    },
    onTap(e) {
      const name = e.currentTarget.dataset.name;
      if (!name) return;
      this.triggerEvent('pick', { name });
    }
  }
});
