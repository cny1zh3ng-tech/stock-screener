import { createRouter, createWebHashHistory } from 'vue-router'

// A fresh launch opens the strike zone. Keep explicit hashes, including #/ (dashboard).
if (!window.location.hash) history.replaceState(history.state, '', '#/screen')

/** Hash 路由：静态托管在任意子路径下都能直接打开，无需服务器重写规则 */
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./ui/pages/HomePage.vue') },
    { path: '/screen', name: 'screen', component: () => import('./ui/pages/ScreenerPage.vue') },
    { path: '/results', name: 'results', component: () => import('./ui/pages/ResultsPage.vue') },
    { path: '/templates', name: 'templates', component: () => import('./ui/pages/TemplatesPage.vue') },
    { path: '/stock/:code', name: 'stock', component: () => import('./ui/pages/StockDetailPage.vue'), props: true },
    { path: '/watchlist', name: 'watchlist', component: () => import('./ui/pages/WatchlistPage.vue') },
    { path: '/portfolio', name: 'portfolio', component: () => import('./ui/pages/PortfolioPage.vue') },
    { path: '/portfolio/:code', name: 'position', component: () => import('./ui/pages/PositionDetailPage.vue'), props: true },
    { path: '/trade/new', name: 'trade-new', component: () => import('./ui/pages/TradeFormPage.vue'), props: true },
    { path: '/trade/:id/edit', name: 'trade-edit', component: () => import('./ui/pages/TradeFormPage.vue'), props: true },
    { path: '/alert/:code', name: 'alert', component: () => import('./ui/pages/AlertFormPage.vue'), props: true },
    { path: '/settings', name: 'settings', component: () => import('./ui/pages/SettingsPage.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior(to, _from, saved) {
    if (saved) return saved
    if (to.hash) return { el: to.hash, top: 0 }
    return { top: 0 }
  },
})

/** 显示底部 Tab 的一级页面 */
export const TAB_PATHS = ['/', '/screen', '/portfolio', '/settings']
