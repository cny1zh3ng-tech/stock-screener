<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import NoticeBar from '../components/NoticeBar.vue'
import RangeFilter, { type RangeInfo } from '../components/RangeFilter.vue'
import MultiSelectField from '../components/MultiSelectField.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import Toggle from '../components/Toggle.vue'
import SortSheet from '../components/SortSheet.vue'
import { useScreenStore } from '../../stores/screen'
import { useMarketStore } from '../../stores/market'
import { FIELD_META, type FieldMeta } from '../../core/metrics'
import { MODULE_FIELDS, type FinModule } from '../../core/finmetrics'
import { hasColumnData, isFinField, type RangeField, type Snapshot } from '../../core/screener'
import { reportTypeOf } from '../../data/sources/eastmoney'
import { SW_UNCLASSIFIED } from '../../types'

const router = useRouter()
const screen = useScreenStore()
const market = useMarketStore()

const meta: Record<string, FieldMeta> = FIELD_META

function infoOf(m: FieldMeta): RangeInfo {
  return { formula: m.formula, source: m.source, frequency: m.frequency, computed: m.computed }
}

function getUiRange(field: RangeField): { lo: number | null; hi: number | null } {
  const r = screen.conditions.ranges[field]
  const s = meta[field].scale
  return { lo: r?.lo == null ? null : r.lo / s, hi: r?.hi == null ? null : r.hi / s }
}
function setUiRange(field: RangeField, v: { lo: number | null; hi: number | null }) {
  const s = meta[field].scale
  const cur = screen.conditions.ranges
  const next = { lo: v.lo == null ? null : Math.round(v.lo * s * 1e6) / 1e6, hi: v.hi == null ? null : Math.round(v.hi * s * 1e6) / 1e6 }
  if (next.lo === null && next.hi === null) delete cur[field]
  else cur[field] = next
}

const payoutDisabled = computed(() => !market.dividendReady)
const payoutReason = '分红汇总数据准备中：请在电脑上运行静态数据脚本后刷新，该条件暂不可用'
/** 备用行情来源（腾讯）不提供 60 日涨幅：快照里没有该数据时条件置灰 */
const chg60dDisabled = computed(() => !market.chg60dAvailable)
const CHG60D_REASON = '备用行情来源暂不提供该数据'
const FIN_REASON = '财务报表尚未同步：请在设置中点击“同步财务数据”，或稍后重新打开应用'
const FIN_EMPTY_REASON = '暂无该指标的数据（相关公司尚未披露，或数据源未提供）'

/* ---------- 条件模块（可点选） ---------- */
type ModuleKey = 'market' | FinModule
const MODULES: Array<{ key: ModuleKey; label: string; fields: RangeField[] }> = [
  { key: 'market', label: '行情估值', fields: ['peTtm', 'payout', 'roe', 'totalMv', 'changePct', 'turnover', 'volumeRatio', 'chg60d'] },
  { key: 'balance', label: '资产负债表', fields: MODULE_FIELDS.balance as RangeField[] },
  { key: 'income', label: '利润表', fields: MODULE_FIELDS.income as RangeField[] },
  { key: 'cashflow', label: '现金流量表', fields: MODULE_FIELDS.cashflow as RangeField[] },
  { key: 'key', label: '关键指标', fields: MODULE_FIELDS.key as RangeField[] },
]
const MODULE_TAB_KEY = 'screener.module'
const activeModule = ref<ModuleKey>(readModule())
const activeFields = computed(() => MODULES.find((m) => m.key === activeModule.value)?.fields ?? [])
function readModule(): ModuleKey {
  const saved = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(MODULE_TAB_KEY)
  return saved && MODULES.some((m) => m.key === saved) ? (saved as ModuleKey) : 'market'
}
watch(activeModule, (v) => {
  if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(MODULE_TAB_KEY, v)
})
function moduleActiveCount(key: ModuleKey): number {
  const ranges = screen.conditions.ranges
  return (MODULES.find((m) => m.key === key)?.fields ?? []).filter((f) => {
    const r = ranges[f]
    return !!r && (r.lo !== null || r.hi !== null)
  }).length
}
const finModuleNote = computed(() => {
  if (activeModule.value === 'market') return null
  const d = market.finReportDate
  return `报告期 ${d ?? '—'}${d ? `（${reportTypeOf(d)}）` : ''} · 资产负债表为期末余额，利润表与现金流量表为最近四个季度合计 · 金额单位：亿元 · 银行、保险、证券等金融类公司暂无通用报表数据，设置报表条件时会被排除`
})

/** 当前快照里完全没有数据的报表字段（数据源未提供该项目的公司占全部时不置灰，只有全市场都为空才置灰） */
const emptyFinFields = computed(() => {
  const snap: Snapshot | null = market.snapshot
  if (!snap) return new Set<string>()
  const out = new Set<string>()
  for (const f of activeFields.value) if (isFinField(f) && !hasColumnData(snap, f)) out.add(f)
  return out
})

function isDisabled(f: RangeField): boolean {
  if (f === 'payout') return payoutDisabled.value
  if (f === 'chg60d') return chg60dDisabled.value
  if (isFinField(f)) return !market.finReady || emptyFinFields.value.has(f)
  return false
}
function disabledReasonOf(f: RangeField): string {
  if (f === 'payout') return payoutReason
  if (f === 'chg60d') return CHG60D_REASON
  if (isFinField(f)) return market.finReady ? FIN_EMPTY_REASON : FIN_REASON
  return ''
}

function fmtRange(r: { lo: number | null; hi: number | null }, fmt: (v: number) => string) {
  if (r.lo !== null && r.hi !== null) return `${fmt(r.lo)}~${fmt(r.hi)}`
  if (r.lo !== null) return `≥${fmt(r.lo)}`
  if (r.hi !== null) return `≤${fmt(r.hi)}`
  return '不限'
}

const counts = computed(() => {
  const snap = market.snapshot
  const empty = { sw: {}, em: {}, concepts: {}, regions: {} } as Record<string, Record<string, number>>
  if (!snap) return empty
  const sw: Record<string, number> = {}
  const em: Record<string, number> = {}
  const regions: Record<string, number> = {}
  const concepts: Record<string, number> = {}
  for (let i = 0; i < snap.n; i++) {
    const a = snap.lists.sw[snap.swCode[i]]
    if (a) sw[a] = (sw[a] ?? 0) + 1
    if (snap.emCode[i] >= 0) {
      const b = snap.lists.em[snap.emCode[i]]
      if (b) em[b] = (em[b] ?? 0) + 1
    }
    if (snap.regionCode[i] >= 0) {
      const c = snap.lists.regions[snap.regionCode[i]]
      if (c) regions[c] = (regions[c] ?? 0) + 1
    }
    for (const k of snap.concepts[i]) {
      const name = snap.lists.concepts[k]
      if (name) concepts[name] = (concepts[name] ?? 0) + 1
    }
  }
  return { sw, em, concepts, regions }
})

const chips = computed(() => {
  const out: Array<{ key: string; text: string }> = []
  const c = screen.conditions
  for (const f of Object.keys(meta) as RangeField[]) {
    const r = c.ranges[f]
    if (!r || (r.lo === null && r.hi === null)) continue
    const m = meta[f]
    const fmt = (v: number) => (v / m.scale).toFixed(m.digits)
    const text = `${fmtRange(r, fmt)}${m.unit}`
    out.push({ key: `range:${f}`, text: `${m.label} ${text}` })
  }
  if (c.st === 'non_st') out.push({ key: 'st', text: '仅非 ST' })
  if (c.st === 'st') out.push({ key: 'st', text: '仅 ST' })
  if (c.sw.length) out.push({ key: 'sw', text: `申万 ${c.sw.map((x) => (x === SW_UNCLASSIFIED ? x : x.replace(/(Ⅰ|Ⅱ|Ⅲ)$/, ''))).join('、')}` })
  if (c.em.length) out.push({ key: 'em', text: `东财行业 ${c.em.join('、')}` })
  if (c.concepts.length) out.push({ key: 'concepts', text: `概念 ${c.concepts.slice(0, 2).join('、')}${c.concepts.length > 2 ? ` 等 ${c.concepts.length} 个` : ''}` })
  if (c.regions.length) out.push({ key: 'regions', text: `地域 ${c.regions.join('、')}` })
  return out
})

function removeChip(key: string) {
  const c = screen.conditions
  if (key === 'st') c.st = 'all'
  else if (key === 'sw') c.sw = []
  else if (key === 'em') c.em = []
  else if (key === 'concepts') c.concepts = []
  else if (key === 'regions') c.regions = []
  else if (key.startsWith('range:')) delete c.ranges[key.slice(6) as RangeField]
}

const sortOpen = ref(false)
const sortLabelNow = computed(() => {
  const f = screen.sortField === 'code' ? '代码' : meta[screen.sortField as RangeField]?.label ?? screen.sortField
  return `${f} ${screen.sortDesc ? '↓' : '↑'}`
})

const resultCount = computed(() => screen.filterResult?.rows.length ?? 0)
const excludedCount = computed(() => {
  const e = screen.filterResult?.excluded
  return e ? e.suspended + e.newStocks + e.conditions : 0
})

onMounted(() => {
  void market.ensureMarketFresh()
})

/** 数据不可用的条件不允许保留在已生效的条件里（包括套用模板带进来的条件） */
watch(
  () => [market.dividendReady, market.chg60dAvailable, market.finReady, market.snapshot, screen.conditions.ranges] as const,
  () => {
    const ranges = screen.conditions.ranges
    for (const f of Object.keys(ranges) as RangeField[]) {
      if (ranges[f] && disabledForData(f)) delete ranges[f]
    }
  },
  { deep: true },
)

/** 仅因数据整体不可用而移除（单个字段全市场为空的情况在界面上置灰并提示，不自动移除） */
function disabledForData(f: RangeField): boolean {
  if (f === 'payout') return !market.dividendReady
  if (f === 'chg60d') return !market.chg60dAvailable
  if (isFinField(f)) return !market.finReady
  return false
}
</script>

<template>
  <main class="page page--tab page--tab-bar screener">
    <header class="sc-head">
      <h1 class="sc-title">筛选条件</h1>
      <button type="button" class="sc-link" @click="router.push('/templates')">模板</button>
    </header>

    <NoticeBar v-if="!market.snapshot" kind="info" :text="market.progress?.label ?? '正在读取行情数据，完成后即可筛选'" />
    <NoticeBar v-else-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />
    <p v-if="market.snapshot && market.quoteTimeLabel" class="sc-source num tertiary">
      行情来源：{{ market.quoteSourceLabel || '未知' }} · 更新于 {{ market.quoteTimeLabel }}
      <template v-if="market.quoteSource === 'tencent'">（备用来源，60 日涨幅、上市日期与行业板块条件暂不可用）</template>
    </p>

    <div v-if="chips.length" class="chip-row sc-chips" aria-label="已生效的条件">
      <button v-for="c in chips" :key="c.key" type="button" class="chip chip--active" :aria-label="`移除条件 ${c.text}`" @click="removeChip(c.key)">
        {{ c.text }} <span aria-hidden="true">×</span>
      </button>
      <button type="button" class="sc-clear" @click="screen.reset()">清除全部条件</button>
    </div>

    <div v-if="!market.snapshot" class="sc-loading" aria-busy="true">
      <p class="tertiary">正在加载筛选条件…</p>
      <div class="skeleton skeleton--title"></div>
      <div class="skeleton skeleton--text"></div>
      <div class="skeleton skeleton--title"></div>
      <div class="skeleton skeleton--text"></div>
    </div>

    <template v-else>
      <div class="sc-tabs" role="tablist" aria-label="条件分类">
        <button
          v-for="m in MODULES"
          :key="m.key"
          type="button"
          role="tab"
          class="sc-tab"
          :class="{ 'sc-tab--active': activeModule === m.key }"
          :aria-selected="activeModule === m.key ? 'true' : 'false'"
          @click="activeModule = m.key"
        >
          {{ m.label }}
          <span v-if="moduleActiveCount(m.key)" class="sc-tab__dot" aria-hidden="true"></span>
        </button>
      </div>
      <p v-if="finModuleNote" class="sc-module-note tertiary">{{ finModuleNote }}</p>
      <RangeFilter
        v-for="f in activeFields"
        :key="f"
        :label="meta[f].label"
        :unit="meta[f].unit"
        :min="meta[f].min"
        :max="meta[f].max"
        :step="meta[f].step"
        :digits="meta[f].digits"
        :model-value="getUiRange(f)"
        :disabled="isDisabled(f)"
        :disabled-reason="disabledReasonOf(f)"
        :info="infoOf(meta[f])"
        @update:model-value="setUiRange(f, $event)"
      />

      <h2 class="group-label">分类</h2>
      <div class="sc-st">
        <span class="sc-st__label">是否 ST</span>
        <SegmentedControl
          :options="[
            { value: 'all', label: '全部' },
            { value: 'non_st', label: '仅非 ST' },
            { value: 'st', label: '仅 ST' },
          ]"
          :model-value="screen.conditions.st"
          aria-label="是否 ST"
          @update:model-value="screen.conditions.st = $event as 'all' | 'non_st' | 'st'"
        />
      </div>
      <MultiSelectField
        label="申万行业"
        :options="market.snapshot.lists.sw"
        :counts="counts.sw"
        :model-value="screen.conditions.sw"
        :disabled="!market.swReady"
        :disabled-reason="market.swReady ? '' : '申万行业映射尚未生成：请在电脑上运行静态数据脚本，该条件暂不可用'"
        @update:model-value="screen.conditions.sw = $event"
      />
      <MultiSelectField
        label="东财行业"
        :options="market.snapshot.lists.em"
        :counts="counts.em"
        :model-value="screen.conditions.em"
        @update:model-value="screen.conditions.em = $event"
      />
      <MultiSelectField
        label="概念板块"
        :options="market.snapshot.lists.concepts"
        :counts="counts.concepts"
        :model-value="screen.conditions.concepts"
        @update:model-value="screen.conditions.concepts = $event"
      />
      <MultiSelectField
        label="地域板块"
        :options="market.snapshot.lists.regions"
        :counts="counts.regions"
        :model-value="screen.conditions.regions"
        @update:model-value="screen.conditions.regions = $event"
      />

      <h2 class="group-label">默认排除</h2>
      <Toggle
        :model-value="screen.options.excludeSuspended"
        label="排除停牌股"
        description="停牌股票没有最新价，默认不参与筛选"
        @update:model-value="screen.excludeSuspended = $event"
      />
      <Toggle
        :model-value="screen.options.excludeNew"
        label="排除上市不满一年的股票"
        :description="
          market.listDateUnknown > 0
            ? `上市不足 365 天的股票默认不参与筛选。备用行情来源暂不提供上市日期：有 ${market.listDateUnknown} 只股票的上市日期未知，开启该开关时不会被排除。`
            : '上市不足 365 天的股票默认不参与筛选'
        "
        @update:model-value="screen.excludeNew = $event"
      />
    </template>

    <div class="bottom-bar bottom-bar--above-tabs">
      <div class="bottom-bar__main">
        <span class="sc-count num">{{ resultCount }} 只</span>
        <span class="sc-excluded">{{ resultCount === 0 && screen.breakdown.length ? '点“查看结果”查看原因为 0 的说明' : `已排除 ${excludedCount} 只` }}</span>
      </div>
      <button type="button" class="btn sc-sort" aria-label="更改排序" @click="sortOpen = true">排序 {{ sortLabelNow }}</button>
      <button type="button" class="btn btn--primary sc-go" :disabled="!market.snapshot" :aria-disabled="!market.snapshot" :title="market.snapshot ? '' : '行情数据同步完成后才能查看结果'" @click="router.push('/results')">查看结果</button>
    </div>

    <SortSheet v-model:open="sortOpen" />
  </main>
</template>

<style scoped>
.sc-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: var(--s-2);
  padding: var(--s-1);
  border-radius: var(--radius-button);
  background: var(--bg-sunken);
}
.sc-tab {
  flex: 1;
  min-width: 0;
  min-height: var(--tap-min);
  padding: 0 4px;
  border-radius: 8px;
  font-size: 13px;
  color: var(--text-secondary);
  position: relative;
  white-space: nowrap;
  transition:
    background-color var(--dur-micro) var(--ease),
    color var(--dur-micro) var(--ease);
}
.sc-tab--active {
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-weight: 600;
}
.sc-tab__dot {
  position: absolute;
  top: 7px;
  right: 6px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}
.sc-module-note {
  margin: 0 0 var(--s-2);
  font-size: var(--fs-12);
}
.sc-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--s-2);
}
.sc-title {
  font-size: var(--fs-24);
  font-weight: 700;
  margin: 0;
}
.sc-link {
  min-height: var(--tap-min);
  min-width: var(--tap-min);
  color: var(--accent);
  font-weight: 600;
}
.sc-source {
  margin: 0 0 var(--s-2);
  font-size: var(--fs-12);
}
.sc-chips {
  margin-bottom: var(--s-2);
}
.sc-clear {
  min-height: var(--tap-min);
  color: var(--accent);
  font-size: var(--fs-12);
}
.sc-loading {
  display: flex;
  flex-direction: column;
  gap: var(--s-3);
}
.sc-st {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.sc-st__label {
  font-weight: 500;
}
.sc-count {
  font-size: var(--fs-19);
  font-weight: 600;
}
.sc-excluded {
  display: block;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.sc-sort {
  font-size: var(--fs-12);
  padding: 0 var(--s-2);
}
.sc-go {
  padding: 0 var(--s-3);
}
</style>
