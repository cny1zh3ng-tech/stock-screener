<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import Sheet from '../components/Sheet.vue'
import { useTemplateStore, TemplateError } from '../../stores/templates'
import { useScreenStore } from '../../stores/screen'
import { useToast } from '../../composables/useToast'
import type { ScreenConditions } from '../../core/screener'
import { FIELD_META } from '../../core/metrics'

const router = useRouter()
const templates = useTemplateStore()
const screen = useScreenStore()
const toast = useToast()

const pendingDelete = ref<string | null>(null)
const renaming = ref<string | null>(null)
const renameText = ref('')
const renameError = ref('')

function fmtRange(r: { lo: number | null; hi: number | null }, fmt: (v: number) => string) {
  if (r.lo !== null && r.hi !== null) return `${fmt(r.lo)}~${fmt(r.hi)}`
  if (r.lo !== null) return `≥${fmt(r.lo)}`
  if (r.hi !== null) return `≤${fmt(r.hi)}`
  return '不限'
}

function summaryOf(t: { conditionsJson: string; sortField: string }): string {
  try {
    const c = JSON.parse(t.conditionsJson) as Partial<ScreenConditions>
    const parts: string[] = []
    for (const [f, r] of Object.entries(c.ranges ?? {})) {
      const m = FIELD_META[f as keyof typeof FIELD_META]
      if (!m || !r || (r.lo === null && r.hi === null)) continue
      const fmt = (v: number) => (v / m.scale).toFixed(m.digits)
      parts.push(`${m.label} ${fmtRange(r, fmt)}${m.unit}`)
    }
    if (c.st === 'non_st') parts.push('非 ST')
    if (c.st === 'st') parts.push('仅 ST')
    if (c.sw?.length) parts.push(`申万 ${c.sw.length} 个行业`)
    if (c.em?.length) parts.push(`东财行业 ${c.em.length} 个`)
    if (c.concepts?.length) parts.push(`概念 ${c.concepts.length} 个`)
    if (c.regions?.length) parts.push(`地域 ${c.regions.length} 个`)
    const sortName = FIELD_META[t.sortField as keyof typeof FIELD_META]?.label ?? (t.sortField === 'code' ? '代码' : t.sortField)
    return (parts.join(' · ') || '无条件（全部股票）') + ` · 排序：${sortName}`
  } catch {
    return '条件无法解析'
  }
}

const updatedAtLabel = computed(() => (t: { updatedAt: number }) => {
  const d = new Date(t.updatedAt)
  return `${d.getMonth() + 1}月${d.getDate()}日`
})

async function applyTemplate(id: string) {
  await templates.apply(id)
  toast.success('已套用模板')
  router.push('/results')
}

async function editTemplate(id: string) {
  const t = templates.list.find((x) => x.templateId === id)
  if (!t) return
  screen.applyTemplate(t)
  toast.info('已载入模板条件，修改后可覆盖保存')
  router.push('/screen')
}

function startRename(id: string) {
  const t = templates.list.find((x) => x.templateId === id)
  if (!t) return
  renaming.value = id
  renameText.value = t.name
  renameError.value = ''
}

async function confirmRename() {
  if (!renaming.value) return
  try {
    await templates.rename(renaming.value, renameText.value)
    renaming.value = null
    toast.success('已重命名')
  } catch (err) {
    renameError.value = err instanceof TemplateError ? err.message : '重命名失败'
  }
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  await templates.remove(pendingDelete.value)
  pendingDelete.value = null
  toast.info('已删除模板')
}
</script>

<template>
  <main class="page">
    <PageHeader title="筛选模板" />

    <EmptyState
      v-if="!templates.list.length"
      title="还没有筛选模板"
      description="在筛选器设置好条件后，点「查看结果」页右上角的「保存为模板」，就能每天一键套用。"
      action-text="去设置筛选条件"
      @action="router.push('/screen')"
    />
    <div v-else class="rows">
      <div v-for="t in templates.list" :key="t.templateId" class="tpl">
        <button type="button" class="row tpl__main" @click="applyTemplate(t.templateId)">
          <span class="row__main">
            <span class="row__title">{{ t.name }} <span class="num row__sub">已用 {{ t.useCount }} 次 · {{ updatedAtLabel(t) }}</span></span>
            <span class="row__sub summary">{{ summaryOf(t) }}</span>
          </span>
          <span class="chev" aria-hidden="true">›</span>
        </button>
        <div class="tpl__actions">
          <button type="button" class="btn btn--sm" @click="applyTemplate(t.templateId)">套用模板</button>
          <button type="button" class="btn btn--sm" @click="editTemplate(t.templateId)">修改条件</button>
          <button type="button" class="btn btn--sm" @click="startRename(t.templateId)">重命名</button>
          <button type="button" class="btn btn--sm btn--danger" @click="pendingDelete = t.templateId">删除模板</button>
        </div>
      </div>
    </div>

    <Sheet :open="!!renaming" title="重命名模板" @close="renaming = null">
      <div class="field">
        <label class="field__label" for="rename-input">模板名称</label>
        <input id="rename-input" v-model="renameText" class="input" type="text" maxlength="20" @keydown.enter="confirmRename" />
        <p v-if="renameError" class="field__error" role="alert">{{ renameError }}</p>
      </div>
      <template #footer>
        <button type="button" class="btn btn--primary btn--block" :disabled="!renameText.trim()" @click="confirmRename">保存名称</button>
      </template>
    </Sheet>

    <ConfirmDialog
      :open="!!pendingDelete"
      title="删除这个模板？"
      :message="`删除后无法恢复；模板保存的条件不会影响当前的筛选条件。`"
      confirm-text="删除模板"
      @cancel="pendingDelete = null"
      @confirm="confirmDelete"
    />
  </main>
</template>

<style scoped>
.tpl {
  border-bottom: 1px solid var(--border-subtle);
}
.tpl .row {
  border-bottom: 0;
}
.tpl__actions {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--s-2);
  padding: 0 0 var(--s-3);
}
.tpl__actions .btn {
  padding: 0 var(--s-1);
  font-size: var(--fs-12);
}
.summary {
  color: var(--text-secondary);
}
.chev {
  color: var(--text-tertiary);
  font-size: var(--fs-24);
  line-height: 1;
}
.row__sub {
  margin-left: var(--s-2);
  font-size: var(--fs-12);
}
</style>
