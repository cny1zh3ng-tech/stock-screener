import { reactive } from 'vue'

export interface ToastItem {
  id: number
  text: string
  kind: 'info' | 'error' | 'success'
}

const state = reactive<{ items: ToastItem[] }>({ items: [] })
let seq = 0

/** 轻提示：用于“已加入自选”“已保存规则”等操作结果反馈 */
export function useToast() {
  function show(text: string, kind: ToastItem['kind'] = 'success', durationMs = 2200) {
    const id = ++seq
    state.items.push({ id, text, kind })
    setTimeout(() => {
      const i = state.items.findIndex((t) => t.id === id)
      if (i >= 0) state.items.splice(i, 1)
    }, durationMs)
  }
  return { state, show, info: (t: string) => show(t, 'info'), error: (t: string) => show(t, 'error'), success: (t: string) => show(t, 'success') }
}
