import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { AlertRule, WatchItem } from '../types'
import { Repository } from '../data/repository'
import { uid } from '../core/portfolio'
import { DEFAULT_SETTINGS } from '../types'

const repo = new Repository()

/** 自选与止盈止损规则（二者都作用于“我在关注的股票”） */
export const useWatchStore = defineStore('watch', () => {
  const items = ref<WatchItem[]>([])
  const rules = ref<AlertRule[]>([])
  const loaded = ref(false)

  const codes = computed(() => items.value.map((w) => w.code))
  const codeSet = computed(() => new Set(codes.value))

  async function load() {
    const [w, r] = await Promise.all([repo.loadWatchlist(), repo.loadAlertRules()])
    items.value = w
    rules.value = r
    loaded.value = true
  }

  function has(code: string): boolean {
    return codeSet.value.has(code)
  }

  async function add(code: string): Promise<boolean> {
    if (has(code)) return false
    await repo.addWatch(code)
    await load()
    return true
  }

  async function remove(code: string): Promise<void> {
    await repo.removeWatch(code)
    await repo.softDeleteAlertRulesForCode(code)
    await load()
  }

  function ruleOf(code: string): AlertRule | undefined {
    return rules.value.find((r) => r.code === code)
  }

  async function saveRule(input: Omit<AlertRule, 'ruleId' | 'createdAt' | 'updatedAt' | 'deletedAt'> & { ruleId?: string }): Promise<void> {
    const now = Date.now()
    const rule: AlertRule = {
      ruleId: input.ruleId ?? uid(),
      code: input.code,
      kind: input.kind,
      tpLow: input.tpLow,
      tpHigh: input.tpHigh,
      slLow: input.slLow,
      slHigh: input.slHigh,
      nearPct: input.nearPct ?? DEFAULT_SETTINGS.nearPct,
      enabled: input.enabled ?? true,
      createdAt: rules.value.find((r) => r.ruleId === input.ruleId)?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
    }
    await repo.putAlertRule(rule)
    await load()
  }

  async function deleteRule(ruleId: string): Promise<void> {
    await repo.softDeleteAlertRule(ruleId)
    await load()
  }

  return { items, rules, loaded, codes, codeSet, load, has, add, remove, ruleOf, saveRule, deleteRule }
})
