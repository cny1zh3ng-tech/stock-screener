import { ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_SETTINGS, type Settings } from '../types'
import { loadSettings, saveSettings } from '../data/db'

/** 设置：刷新间隔、“即将进入”阈值、默认排除开关（持久化在 IndexedDB meta） */
export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
  const loaded = ref(false)

  async function load() {
    settings.value = await loadSettings()
    loaded.value = true
  }

  async function update(patch: Partial<Settings>) {
    settings.value = { ...settings.value, ...patch }
    await saveSettings(settings.value)
  }

  function reset() {
    return update({ ...DEFAULT_SETTINGS })
  }

  return { settings, loaded, load, update, reset }
})
