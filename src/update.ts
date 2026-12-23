import { ref } from 'vue'

declare const __BUILD_ID__: string
export const buildVersion = 'V6.1 · ' + __BUILD_ID__
export const updateStatus = ref('')
export const updateReady = ref(false)
let work:Promise<void>|null = null
let reloading = false
let lastCheck = 0

// A new worker must finish precaching the release before it can activate.
export function applyUpdate() {
  if (!updateReady.value || reloading || document.visibilityState === 'hidden') return
  if (/^#\/(trade|alert|templates)(\/|$)/.test(location.hash) ||
      document.activeElement?.matches('input, textarea, [contenteditable]') ||
      document.querySelector('[role="dialog"],.sc-sheet[inert]')) return
  reloading = true
  location.reload()
}

async function check() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    updateStatus.value = '此环境不支持自动更新'
    return
  }
  lastCheck = Date.now()
  updateStatus.value = '正在检查…'
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', {scope:'./',updateViaCache:'none'})
    if (!reg.installing && !reg.waiting) await reg.update()
    if (reg.installing || reg.waiting) {
      updateStatus.value = '正在下载应用…'
      const worker = reg.installing || reg.waiting
      worker?.addEventListener('statechange',()=>{
        if (worker.state === 'redundant') updateStatus.value = '下载失败，已保留当前版本'
        if (worker.state === 'activated') updateStatus.value = '应用已就绪'
      })
    } else updateStatus.value = '已检查更新'
  } catch {
    updateStatus.value = '暂时无法检查，请联网重试'
  }
}
export function checkUpdate() {
  if (updateReady.value) { applyUpdate(); return }
  work ??= check().finally(()=>{ work=null })
  return work
}
export function watchUpdates() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  let controlled = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if (!navigator.serviceWorker.controller) return
    if (controlled) {
      updateReady.value = true
      applyUpdate()
    }
    controlled = true
  })
  function wake() {
    if (document.visibilityState !== 'visible') return
    if (updateReady.value || Date.now()-lastCheck>60000) void checkUpdate()
  }
  window.addEventListener('pageshow',wake)
  window.addEventListener('online',()=>void checkUpdate())
  document.addEventListener('visibilitychange',wake)
  void checkUpdate()
}
