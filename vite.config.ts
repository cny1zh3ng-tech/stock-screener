import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import basicSsl from '@vitejs/plugin-basic-ssl'

// 局域网真机调试 PWA（Service Worker / 添加到主屏幕）需要 HTTPS：
//   HTTPS=1 npm run dev   —— 启用 HTTPS。优先使用 scripts/make-cert.mjs 生成的证书（.certs/localhost.crt，
//                          包含本机局域网 IP，可在 iPhone 上安装并信任）；没有时退回 basic-ssl 的临时证书（只能本机访问）。
const useHttps = process.env.HTTPS === '1'
const rootDir = fileURLToPath(new URL('.', import.meta.url))
const certFile = process.env.HTTPS_CERT ?? `${rootDir}.certs/localhost.crt`
const keyFile = process.env.HTTPS_KEY ?? `${rootDir}.certs/localhost.key`
const hasLocalCert = existsSync(certFile) && existsSync(keyFile)
const httpsOptions = useHttps ? (hasLocalCert ? { key: readFileSync(keyFile), cert: readFileSync(certFile) } : {}) : undefined

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  define: { __BUILD_ID__: JSON.stringify(process.env.GITHUB_SHA?.slice(0,7) || '本地版') },
  plugins: [
    vue(),
    ...(useHttps && !hasLocalCert ? [basicSsl()] : []),
    VitePWA({
      injectRegister: false,
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Hitting 好球区',
        short_name: '好球区',
        description: '个人自用的 A 股数据筛选工具（不提供投资建议）',
        theme_color: '#f6f2ea',
        background_color: '#f6f2ea',
        display: 'standalone',
        orientation: 'portrait',
        id: '/stock-screener/',
        start_url: './',
        scope: './',
        lang: 'zh-CN',
        icons: [
          { src: 'icons/icon-192.png?v=5', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png?v=5', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png?v=5', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // Service Worker 只缓存应用外壳，不缓存接口响应与静态数据包（收盘与财务包独立校验）
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,webp,mp4,woff2}'],
        runtimeCaching: [],
        navigateFallback: 'index.html',
      },
      devOptions: { enabled: useHttps },
    }),
  ],
  server: {
    host: true,
    port: 5173,
    https: httpsOptions,
  },
  build: {
    target: 'es2020',
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
