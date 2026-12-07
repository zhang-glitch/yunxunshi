/**
 * 公众号二维码弹层：我的页「关于作者」点开、今日页首次进入自动弹，两处共用同一份。
 * 组件自己管退场动画（leaving），播完 triggerEvent('close') 让外部把 show 清掉；
 * 外部只需给 show，不用关心动画时序。
 */
Component({
  options: { addGlobalClass: true },
  properties: {
    show: { type: Boolean, value: false }
  },
  data: { leaving: false },

  observers: {
    // 外部重新打开时把 leaving 归零，避免上次动画的残留类
    show(v) { if (v && this.data.leaving) this.setData({ leaving: false }); }
  },

  methods: {
    noop() {},
    /** 点遮罩或关闭钮：先播 160ms 退场动画，再通知外部关掉 */
    requestClose() {
      if (!this.data.show || this.data.leaving) return;
      this.setData({ leaving: true });
      setTimeout(() => {
        this.setData({ leaving: false });
        this.triggerEvent('close');
      }, 160);
    }
  }
});
