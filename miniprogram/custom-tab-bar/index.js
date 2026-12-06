Component({
  data: {
    selected: 0,
    hidden: false,
    list: [
      { path: '/pages/index/index',     label: '今日', icon: '/images/tabbar/tab_poem.png',     iconOn: '/images/tabbar/tab_poem_on.png' },
      { path: '/pages/category/category', label: '诗册', icon: '/images/tabbar/tab_category.png', iconOn: '/images/tabbar/tab_category_on.png' },
      { path: '/pages/search/search',   label: '寻句', icon: '/images/tabbar/tab_search.png',   iconOn: '/images/tabbar/tab_search_on.png' },
      { path: '/pages/mine/mine',       label: '我的', icon: '/images/tabbar/tab_mine.png',     iconOn: '/images/tabbar/tab_mine_on.png' }
    ]
  },
  methods: {
    switchTab(e) {
      const { path, index } = e.currentTarget.dataset;
      if (index === this.data.selected) {
        // 再点当前 tab：页面若有 onTabRetap 就交给它（如诗册页回朝代网格），否则回到顶部
        const pages = getCurrentPages();
        const cur = pages[pages.length - 1];
        if (cur && typeof cur.onTabRetap === 'function') cur.onTabRetap();
        else wx.pageScrollTo({ scrollTop: 0, duration: 200 });
        return;
      }
      wx.switchTab({ url: path });
    }
  }
});
