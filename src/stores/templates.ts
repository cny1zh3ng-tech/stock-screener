import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { Repository } from '../data/repository'
import type { FilterTemplate } from '../data/db'
import { uid } from '../core/portfolio'
import { useScreenStore, TEMPLATE_LIMIT } from './screen'

export class TemplateError extends Error {}

/** 筛选模板：保存、命名、调用、修改、删除 */
export const useTemplateStore = defineStore('templates', () => {
  const list = ref<FilterTemplate[]>([])
  const loaded = ref(false)
  const repo = new Repository()

  const recent = computed(() => [...list.value].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3))

  async function load() {
    list.value = await repo.loadTemplates()
    loaded.value = true
  }

  function nameExists(name: string, excludeId?: string): boolean {
    const n = name.trim()
    return list.value.some((t) => t.templateId !== excludeId && t.name === n)
  }

  async function save(input: { templateId?: string; name: string; overwrite?: boolean }): Promise<FilterTemplate> {
    const screen = useScreenStore()
    const name = input.name.trim()
    if (!name) throw new TemplateError('请输入模板名称')
    if (name.length > 20) throw new TemplateError('模板名称最多 20 个字')
    const existing = input.templateId ? list.value.find((t) => t.templateId === input.templateId) : undefined
    if (nameExists(name, existing?.templateId)) throw new TemplateError('已有同名模板，请换一个名称或覆盖保存')
    if (!existing && list.value.length >= TEMPLATE_LIMIT) throw new TemplateError(`模板数量已达上限（${TEMPLATE_LIMIT} 个），请先删除不用的模板`)
    const now = Date.now()
    const row: FilterTemplate = {
      templateId: existing?.templateId ?? uid(),
      name,
      ...screen.toTemplatePayload(),
      useCount: existing?.useCount ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
    }
    await repo.putTemplate(row)
    await load()
    return row
  }

  async function rename(templateId: string, name: string) {
    const t = list.value.find((x) => x.templateId === templateId)
    if (!t) return
    const n = name.trim()
    if (!n) throw new TemplateError('请输入模板名称')
    if (n.length > 20) throw new TemplateError('模板名称最多 20 个字')
    if (nameExists(n, templateId)) throw new TemplateError('已有同名模板，请换一个名称')
    await repo.putTemplate({ ...t, name: n, updatedAt: Date.now() })
    await load()
  }

  async function remove(templateId: string) {
    await repo.softDeleteTemplate(templateId)
    await load()
  }

  async function apply(templateId: string) {
    const t = list.value.find((x) => x.templateId === templateId)
    if (!t) return
    useScreenStore().applyTemplate(t)
    await repo.putTemplate({ ...t, useCount: t.useCount + 1, updatedAt: t.updatedAt })
    await load()
  }

  return { list, loaded, recent, load, save, rename, remove, apply, nameExists }
})
