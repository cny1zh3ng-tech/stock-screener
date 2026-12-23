<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { fmt as numeric, unitOf } from '../hitting/model'
import type { RangeField } from '../../core/screener'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import NoticeBar from '../components/NoticeBar.vue'
import Num from '../components/Num.vue'
import SkeletonList from '../components/SkeletonList.vue'
import Sheet from '../components/Sheet.vue'
import SortSheet from '../components/SortSheet.vue'
import VirtualList from '../components/VirtualList.vue'
import { useScreenStore } from '../../stores/screen'
import { useMarketStore } from '../../stores/market'
import { useTemplateStore, TemplateError } from '../../stores/templates'
import { useWatchStore } from '../../stores/watch'
import { resultRow, type ResultRow, type Snapshot } from '../../core/screener'
import { FIELD_META, describeBreakdown } from '../../core/metrics'

defineOptions({ name: 'ResultsPage' })

const router = useRouter()
const screen = useScreenStore()
const market = useMarketStore()
const templates = useTemplateStore()
const watch = useWatchStore()

const rows = computed<ResultRow[]>(() => {
  const snap: Snapshot | null = market.snapshot
  const fr = screen.filterResult
  if (!snap || !fr) return []
  const out: ResultRow[] = []
  for (const i of fr.rows) out.push(resultRow(snap, i))
  return out
})

const excluded = computed(() => {
  const e = screen.filterResult?.excluded
  return e ? e.suspended + e.newStocks + e.conditions : 0
})
/** 因亏损（PE ≤ 0）被 PE 区间条件排除的数量（已包含在 excluded 内） */
const lossMaking = computed(() => screen.filterResult?.excluded.lossMaking ?? 0)

const sortOpen = ref(false)
const sortLabel = computed(() => {
  const f = screen.sortField === 'code' ? '代码' : FIELD_META[screen.sortField as keyof typeof FIELD_META]?.label ?? screen.sortField
  return `${f} ${screen.sortDesc ? '↓' : '↑'}`
})

const showConditions = ref(true)
const conditionText = computed(() => {
  const c = screen.conditions
  const parts: string[] = []
  for (const [f, r] of Object.entries(c.ranges)) {
    if (!r || (r.lo === null && r.hi === null)) continue
    const m = FIELD_META[f as keyof typeof FIELD_META]
    if (!m) continue
    const fmt = (v: number) => numeric(v / m.scale)
    parts.push(`${m.label} ${fmtRange(r, fmt)}${unitOf(f as RangeField)}`)
  }
  if (c.st !== 'all') parts.push(c.st === 'st' ? '仅 ST' : '仅非 ST')
  if (c.sw.length) parts.push(`申万 ${c.sw.join('、')}`)
  if (c.em.length) parts.push(`东财行业 ${c.em.join('、')}`)
  if (c.concepts.length) parts.push(`概念 ${c.concepts.join('、')}`)
  if (c.regions.length) parts.push(`地域 ${c.regions.join('、')}`)
  const o = screen.options
  parts.push(o.excludeSuspended ? '排除停牌' : '含停牌')
  parts.push(o.excludeNew ? '排除次新股' : '含次新股')
  return parts.join(' · ')
})

/* 保存模板 */
const saveOpen = ref(false)
const name = ref('')
const saveError = ref('')
const saving = ref(false)

function openSave() {
  name.value = ''
  saveError.value = ''
  saveOpen.value = true
}

async function confirmSave() {
  saveError.value = ''
  saving.value = true
  try {
    await templates.save({ name: name.value })
    saveOpen.value = false
  } catch (err) {
    saveError.value = err instanceof TemplateError ? err.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}

function fmtRange(r: { lo: number | null; hi: number | null }, fmt: (v: number) => string) {
  if (r.lo !== null && r.hi !== null) return `${fmt(r.lo)}~${fmt(r.hi)}`
  if (r.lo !== null) return `≥${fmt(r.lo)}`
  if (r.hi !== null) return `≤${fmt(r.hi)}`
  return '不限'
}

function toScreen() {
  router.push('/screen')
}
</script>

<template>
  <main class="results">
    <PageHeader title="筛选结果">
      <button type="button" @click="openSave">保存为模板</button>
    </PageHeader>

    <div class="results__meta">
      <button type="button" class="results__echo" :aria-expanded="showConditions" @click="showConditions = !showConditions">
        <span v-if="screen.blocked.length" class="results__count">条件缺少数据</span><span v-else class="results__count num">共 {{ rows.length }} 只<template v-if="excluded">（已排除 {{ excluded }} 只）</template></span>
        <span class="results__toggle tertiary">{{ showConditions ? '收起条件' : '展开条件' }}</span>
      </button>
      <p v-if="showConditions" class="results__conds tertiary">{{ conditionText || '未设置条件，显示全部股票' }}<template v-if="lossMaking">；已排除 {{ lossMaking }} 只亏损股（PE ≤ 0）</template></p>
      <p class="results__time tertiary num">{{ market.quoteTimeLabel || '—' }} · 财报 {{ market.financeLatestReport || '—' }}</p>
    </div>

    <NoticeBar v-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />

    <div class="results__toolbar">
      <button type="button" class="btn btn--sm results__sort" aria-label="更改排序" @click="sortOpen = true">排序：{{ sortLabel }}</button>
    </div>

    <div class="results__body">
      <SkeletonList v-if="!market.snapshot" :rows="10" />
      <EmptyState v-else-if="screen.blocked.length" title="条件缺少数据" description="本期数据不足以完成筛选，请更新财务或移除缺少数据的条件。" action-text="返回筛选" @action="toScreen" />
      <EmptyState
        v-else-if="!rows.length"
        title="没有符合条件的股票"
        :description="screen.breakdown.length ? '各个数值条件的影响如下（每次只看一个条件，其余条件保持不变）：' : '可能是条件过严，或分红、财务数据尚未就绪导致部分指标缺失。'"
        action-text="放宽条件"
        @action="toScreen"
      >
        <ul v-if="screen.breakdown.length" class="results__why">
          <li v-for="(b, k) in screen.breakdown" :key="k">{{ describeBreakdown(b) }}</li>
        </ul>
        <button type="button" class="btn results__clear" @click="screen.reset(); toScreen()">清除全部条件</button>
      </EmptyState>
      <VirtualList v-else :items="rows" :row-height="76" aria-label="筛选结果列表">
        <template #default="{ item }">
          <button type="button" class="rrow" @click="router.push(`/stock/${item.code}`)">
            <span class="rrow__line">
              <span class="rrow__name">{{ item.name }}</span>
              <span class="num rrow__code">{{ item.code }}</span>
              <span class="rrow__spacer"></span>
              <Num :value="item.price" kind="price" sign="none" />
              <Num :value="item.changePct" kind="signedPct" class="rrow__chg" />
            </span>
            <span class="rrow__metrics num">
              <span>PE <Num :value="item.peTtm" kind="plain" :digits="1" sign="none" /></span>
              <span>支付率 <Num :value="item.payout" kind="pct" :digits="1" sign="none" /></span>
              <span>ROE <Num :value="item.roe" kind="pct" :digits="1" sign="none" /></span>
              <span>市值 <Num :value="item.totalMv" kind="mv" sign="none" /></span>
              <span>换手 <Num :value="item.turnover" kind="pct" sign="none" /></span>
              <span v-if="watch.has(item.code)" class="rrow__watch">自选</span>
            </span>
          </button>
        </template>
      </VirtualList>
    </div>

    <SortSheet v-model:open="sortOpen" />

    <Sheet :open="saveOpen" title="保存为模板" @close="saveOpen = false">
      <div class="field">
        <label class="field__label" for="tpl-name">模板名称</label>
        <input id="tpl-name" v-model="name" class="input" type="text" maxlength="20" placeholder="例如：价值低估" @keydown.enter="confirmSave" />
        <p class="field__hint">将保存当前全部条件、排序和默认排除开关，名称 1~20 个字。</p>
        <p v-if="saveError" class="field__error" role="alert">{{ saveError }}</p>
      </div>
      <p class="tertiary results__tpl-count num">已保存 {{ templates.list.length }} / 50 个模板</p>
      <template #footer>
        <button type="button" class="btn btn--primary btn--block" :disabled="saving || !name.trim()" @click="confirmSave">
          {{ saving ? '保存中…' : '保存模板' }}
        </button>
      </template>
    </Sheet>
  </main>
</template>

<style scoped>
.results__why {
  margin: 0 0 var(--s-3);
  padding: var(--s-2) var(--s-3);
  list-style: none;
  text-align: left;
  font-size: var(--fs-14);
  line-height: 1.6;
  color: var(--text-secondary);
  background: var(--bg-sunken);
  border-radius: var(--radius-button);
}
.results {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  padding: var(--safe-top) var(--page-x) 0;
  max-width: 640px;
  margin: 0 auto;
}
.results__meta {
  margin-bottom: var(--s-2);
}
.results__echo {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  min-height: var(--tap-min);
  text-align: left;
}
.results__count {
  font-size: var(--fs-15);
  font-weight: 600;
}
.results__toggle {
  font-size: var(--fs-12);
}
.results__conds {
  max-height:16dvh;overflow:auto;
  margin: 0 0 var(--s-1);
  font-size: var(--fs-12);
}
.results__time {
  margin: 0;
  font-size: var(--fs-12);
}
.results__sort{color:var(--accent);font-weight:600;background:var(--accent-soft);border:none}
.results__toolbar {
  display: flex;
  justify-content: flex-end;
  padding: var(--s-2) 0;
  border-top: 1px solid var(--border-subtle);
}
.results__body {
  flex: 1;
  min-height: 0;
  border-top: 1px solid var(--border-subtle);
}
.results__clear {
  margin-top: var(--s-2);
  width: 100%;
}
.results__tpl-count {
  font-size: var(--fs-12);
  margin: 0;
}
.rrow {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  width: 100%;
  height: 100%;
  padding: 0 0;
  border-bottom: 1px solid var(--border-subtle);
  text-align: left;
  transition: background-color var(--dur-micro) var(--ease);
}
.rrow:active {
  background: var(--bg-sunken);
}
.rrow__line {
  display: flex;
  align-items: baseline;
  width:100%; gap: var(--s-2);
}
.rrow__name {
  overflow:hidden;text-overflow:ellipsis;
  font-weight: 600;
  white-space: nowrap;
}
.rrow__code {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.rrow__spacer {
  flex: 1;
}
.rrow__chg {
  min-width: 72px;
  text-align: right;
}
/* 指标行：3 列网格，自动换成两行，窄屏下不横向溢出 */
.rrow__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, auto));
  justify-content: space-between;
  width:100%;
  column-gap: var(--s-2);
  row-gap: 2px;
  font-size: var(--fs-12);
  color: var(--text-secondary);
  white-space: nowrap;
}
.rrow__metrics > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.rrow__watch {
  color: var(--accent);
}
</style>
