/**
 * 吸顶区「sticky → fixed」切换器（全站吸顶区共用）。
 *
 * 为什么不用纯 sticky：sticky 的位置是布局阶段算出来的，下方列表追加节点让页面变高时，
 * iOS 会重算一次、中间丢一帧——吸顶区整个闪白。fixed 由合成层钉住，页面怎么变都不动。
 *
 * 做法：吸顶区平时 sticky（贴合过程平滑）；紧贴其上方放一个 2rpx 哨兵（各页 wxss 里哨兵的
 * margin-top 与吸顶区 margin-top 相同、margin-bottom = -(margin-top + 2rpx)，两者顶边重合），
 * 哨兵滚出顶部 = 吸顶区正好贴顶 → 切 fixed，同时在原位补一个等高占位，下方内容不蹿；
 * 哨兵一露头切回 sticky，两个瞬间位置完全重合。
 *
 * 页面接入：
 *   data 加 stuck: false, barH: 0
 *   wxml：<view class="xx-sentinel"/> + <view wx:if="{{stuck}}" class="xx-ph" style="height: {{barH}}px"/>
 *         + 吸顶区 class 带 {{stuck ? 'stuck' : ''}}
 *   wxss：.xx.stuck { position: fixed; top: 0; … }，占位块 margin 与吸顶区 margin-bottom 一致
 *   js：  onReady 里 this._stickyWatch = sticky.watch(this, { sentinel, bar })，
 *         布局稳定后 sticky.measure(this, bar) 预先量高度；onUnload 里 disconnect
 *
 * barH 要尽量预先量好：切换那一帧同步 setData，不用在哨兵触发后再查一次高度——
 * 有透明 padding 的吸顶区（压头图的那种）会在这 1~2 帧里露出下方滚过的内容。
 */

/** 量吸顶区高度（含 padding）写进 barH */
function measure(page, bar) {
  wx.createSelectorQuery().in(page).select(bar).boundingClientRect((rect) => {
    if (rect && rect.height > 0 && Math.round(rect.height) !== page.data.barH) {
      page.setData({ barH: Math.round(rect.height) });
    }
  }).exec();
}

/**
 * 监听哨兵。opts.enabled 可选（返回 false 时忽略本次变化，如寻句页只在结果态吸顶）。
 * 返回 IntersectionObserver，页面在 onUnload 里 disconnect。
 */
function watch(page, opts) {
  const ob = page.createIntersectionObserver({ thresholds: [0] });
  ob.relativeToViewport().observe(opts.sentinel, (res) => {
    // 关键：intersectionRatio === 0 只说明「哨兵完全不在视口里」，无法区分在上方还是下方。
    // 详情页长诗笺把哨兵顶到首屏之外时，初始回调 ratio 就是 0，会被误判成「已滚过」，
    // 导致 tab 栏一进页面就 fixed 钉在顶部。
    // 用 boundingClientRect.top 判方向：top<0 = 哨兵在视口上方（真滚过）；top>=0 = 还没滚到。
    const stuck = res.boundingClientRect.top < 0;
    if (stuck === page.data.stuck) return;
    if (opts.enabled && !opts.enabled.call(page)) {
      // 不在吸顶态（如寻句页未搜索）时哨兵回到视口：把 stuck 复位，免得下次进入吸顶态时沿用旧值
      if (!stuck && page.data.stuck) page.setData({ stuck: false });
      return;
    }
    if (!stuck || page.data.barH > 0) { page.setData({ stuck }); return; }
    // 没预量过（如详情页内容异步渲染）：先量再切，这一两帧吸顶区仍是 sticky、位置不变
    measure(page, opts.bar);
    page.setData({ stuck });
  });
  return ob;
}

module.exports = { watch, measure };
