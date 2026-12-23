<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import StrikeZone from '../hitting/StrikeZone.vue'
import QuickRanges from '../hitting/QuickRanges.vue'
import NoticeBar from '../components/NoticeBar.vue'
import { group, unitOf, fmt as numeric } from '../hitting/model'
import MultiSelectField from '../components/MultiSelectField.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import Toggle from '../components/Toggle.vue'
import { useScreenStore } from '../../stores/screen'
import { useMarketStore } from '../../stores/market'
import { FIELD_META, type FieldMeta } from '../../core/metrics'
import { MODULE_FIELDS, type FinModule } from '../../core/finmetrics'
import { RANGE_FIELDS, type RangeField } from '../../core/screener'
import { reportTypeOf } from '../../data/sources/eastmoney'
import { SW_UNCLASSIFIED } from '../../types'

const router = useRouter()
const screen = useScreenStore()
const market = useMarketStore()

const zone = ref<InstanceType<typeof StrikeZone>>()
const advanced = ref(false)
const swinging = ref(false)
let leaving = false
onBeforeUnmount(() => { leaving = true })
async function showResults() {
  if (swinging.value || !resultCount.value) return
  screen.sortField = 'totalMv'
  screen.sortDesc = true
  swinging.value = true
  try {
    await zone.value?.swing()
    if (!leaving && resultCount.value) await router.push('/results')
  } finally {
    swinging.value = false
  }
}

const progressLabel = computed(() => {
  const p = market.progress
  if (!p) return '正在读取行情数据，完成后即可筛选'
  return p.total > 1 ? p.label + '  ' + p.done + '/' + p.total : p.label
})

const meta: Record<string, FieldMeta> = FIELD_META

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

const pinKey = 'hitting.pinned'
function readPins(): RangeField[] {
  try {
    const raw = JSON.parse(localStorage.getItem(pinKey) ?? 'null')
    if (Array.isArray(raw)) return [...new Set<RangeField>(raw.filter(f => RANGE_FIELDS.includes(f)))]
  } catch { /* Local storage is optional. */ }
  return ['roe', 'peTtm', 'totalMv']
}
const pins = ref(readPins())
function togglePin(field:RangeField) {
  pins.value = pins.value.includes(field) ? pins.value.filter(f=>f!==field) : [...pins.value,field]
  try { localStorage.setItem(pinKey, JSON.stringify(pins.value)) } catch { /* session only */ }
}
function disabledReasonOf(field: RangeField) {
  if (screen.coverage[field]) return ''
  if (field === 'chg60d') return '当前收盘包没有 60 日涨幅，暂不可用。'
  if (['peTtm','totalMv','turnover','changePct','volumeRatio'].includes(field)) return '本期收盘包未提供该指标。'
  if (market.financeSyncing) return '正在读取财务包…'
  return market.financeLatestReport ? '本期财报缺少计算该指标所需的数据。' : '尚未安装财务包，请联网更新。'
}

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
const activeFields = computed(() => (MODULES.find(m => m.key === activeModule.value)?.fields ?? []).slice().sort((a,b) => group(a)-group(b)))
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
    const fmt = (v: number) => numeric(v / m.scale)
    const text = `${fmtRange(r, fmt)}${unitOf(f)}`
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

const visibleChips = computed(() => chips.value.filter(c => advanced.value || !pins.value.some(f => c.key === 'range:'+f && !screen.blocked.includes(f))))

function removeChip(key: string) {
  const c = screen.conditions
  if (key === 'st') c.st = 'all'
  else if (key === 'sw') c.sw = []
  else if (key === 'em') c.em = []
  else if (key === 'concepts') c.concepts = []
  else if (key === 'regions') c.regions = []
  else if (key.startsWith('range:')) delete c.ranges[key.slice(6) as RangeField]
}

const totalCount = computed(() => market.status === 'ready' ? market.snapshot?.n ?? 0 : 0)
const resultCount = computed(() => totalCount.value ? screen.filterResult?.rows.length ?? 0 : 0)

onMounted(() => {
  if (market.status === 'ready') void market.ensureMarketFresh()
})

const viewHeight = ref('')
function fitKeyboard() {
  const focused = document.activeElement
  const editing = focused instanceof HTMLInputElement && focused.classList.contains('bound')
  const vp = window.visualViewport
  viewHeight.value = editing && vp && vp.height < innerHeight - 75 ? vp.height+'px' : ''
  if (editing) requestAnimationFrame(() => focused.scrollIntoView({block:'nearest'}))
}
onMounted(() => {
  window.visualViewport?.addEventListener('resize', fitKeyboard)
  document.addEventListener('focusin', fitKeyboard)
  document.addEventListener('focusout', fitKeyboard)
})
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', fitKeyboard)
  document.removeEventListener('focusin', fitKeyboard)
  document.removeEventListener('focusout', fitKeyboard)
})
</script>

<template>
  <main class="page page--tab page--tab-bar screener" :class="{typing:!!viewHeight}" :style="{height:viewHeight}">
    <StrikeZone ref="zone" :unavailable="!!screen.blocked.length" :count="resultCount" :total="totalCount" />
    <div class="sc-sheet" :inert="swinging || undefined">
    <header class="sc-head">
      <h2 class="sc-title">已选条件 <span class="num">{{ chips.length }}</span></h2>
      <span class="sc-date num" v-if="market.quoteTimeLabel">{{ market.quoteTimeLabel }}</span>
      <button type="button" class="sc-link" :disabled="!totalCount" @click="router.push('/templates')">模板</button>
    </header>

    <NoticeBar v-if="market.status==='error' || market.error" kind="error" :text="market.error || '无法连接数据源'" :action-text="market.errorActionText" @action="market.status==='error' ? market.retryFromBoot() : market.retryLast()" />
    <NoticeBar v-else-if="!market.snapshot || market.status==='loading'" kind="info" :text="progressLabel" />
    <p v-if="market.status==='error'" class="sc-source">{{ market.errorHint }}</p>

    <div v-if="visibleChips.length" class="chip-row sc-chips" aria-label="已生效的条件">
      <button v-for="c in visibleChips" :key="c.key" type="button" class="chip chip--active" :aria-label="`移除条件 ${c.text}`" @click="removeChip(c.key)">
        {{ c.text }} <span aria-hidden="true">×</span>
      </button>
    </div>

    <div v-if="!market.snapshot || !totalCount" class="sc-loading" :aria-busy="market.status !== 'error'">
      <p class="tertiary">{{ market.status === 'error' ? '暂无可用行情' : '正在加载筛选条件…' }}</p>
      <div class="skeleton skeleton--title"></div>
      <div class="skeleton skeleton--text"></div>
      <div class="skeleton skeleton--title"></div>
      <div class="skeleton skeleton--text"></div>
    </div>

    <template v-else>
      <p v-if="screen.blocked.length" role="status" class="sc-source">{{ screen.blocked.map(f=>meta[f].label).join('、') }} 缺少数据。请更新数据或移除对应条件。</p>
      <p v-if="market.lastFinanceError" class="sc-source">{{ market.lastFinanceError }}</p>
      <QuickRanges v-if="pins.length" quick :fields="pins" :pinned="pins" :coverage="screen.coverage" :total="totalCount" :reason="disabledReasonOf" :read="getUiRange" @change="setUiRange" @pin="togglePin" @finance="market.syncFinance()" />
      <p v-else class="sc-source tertiary">在全部指标中打开「常用」，即可固定在这里。</p>
      <button type="button" class="sc-expand" :aria-expanded="advanced" aria-controls="all-fields" @click="advanced = !advanced">{{ advanced ? '收起全部条件　−' : '全部指标与板块　＋' }}</button>
      <div v-if="advanced" id="all-fields">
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
      <QuickRanges :fields="activeFields" :pinned="pins" :coverage="screen.coverage" :total="totalCount" :reason="disabledReasonOf" :read="getUiRange" @change="setUiRange" @pin="togglePin" @finance="market.syncFinance()" />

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
        :disabled-reason="market.swReady ? '' : '本机暂无行业映射，请联网后重试'"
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
        description="停牌或无有效成交的股票默认不参与筛选"
        @update:model-value="screen.excludeSuspended = $event"
      />
      <Toggle
        :model-value="screen.options.excludeNew"
        label="排除上市不满一年的股票"
        :description="
          market.listDateUnknown > 0
            ? `上市不足 365 天的股票默认不参与筛选。腾讯行情暂不提供上市日期：有 ${market.listDateUnknown} 只股票的上市日期未知，开启该开关时不会被排除。`
            : '上市不足 365 天的股票默认不参与筛选'
        "
        @update:model-value="screen.excludeNew = $event"
      />
      </div>
      <p v-if="market.quoteTimeLabel" class="sc-source tertiary">
        {{ market.quoteSourceLabel }} · 全市场 {{ market.snapshot.n.toLocaleString() }} · 财报 {{ market.financeLatestReport || "—" }}
      </p>
    </template>
    <details class="sc-source tertiary">
      <summary>动作与数据说明</summary>
      <p>常用指标和上次筛选条件保存在本机。重置只清除条件。区间两端留空表示不限，可直接输入滑轨以外的数值。</p>
      <p>占比按筛选结果数除以当前快照中的全部股票数计算，含默认排除项。暂无结果时回到准备姿态。</p>
      <p>占比越小，打者越靠近挥棒姿势。待机时圆圈随呼吸轻微收放，数值不受影响。棒球动画由即梦 AI 生成。</p>
    </details>
    </div>

    <div class="bottom-bar bottom-bar--above-tabs">
      <button type="button" class="sc-clear" :disabled="!chips.length || swinging" @click="screen.reset()">重置</button>
      <button v-if="screen.blocked.length" class="btn sc-go" disabled>条件缺少数据</button>
      <button v-else-if="totalCount && !resultCount" type="button" class="btn sc-go" @click="router.push('/results')">无结果 · 查看原因</button>
      <button v-else type="button" class="btn btn--primary sc-go" :disabled="!resultCount || swinging" :aria-label="resultCount ? '查看结果' : '等待行情'" @click="showResults">{{ resultCount ? '查看结果　→' : '等待行情' }}</button>
    </div>


  </main>
</template>

<style scoped>
.screener {
  --accent: #852c36;
  --accent-soft: #852c3614;
  position:fixed;inset:0;display:flex;flex-direction:column;
  height:100vh;height:100dvh;overflow:hidden;
  padding: var(--safe-top) 0 calc(126px + var(--safe-bottom));
  max-width: 462px;
  background:var(--bg-surface);
  min-height:0;
}
.screener :deep(.field) {flex:none;width:100%;height:min(86vw,37dvh);aspect-ratio:auto}
.screener.typing{padding-bottom:0}
.screener.typing :deep(.field){height:min(35%,214px)}
.screener.typing .bottom-bar{visibility:hidden}
.sc-sheet{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scroll-padding:40px;z-index:1}
.sc-tabs{overflow-x:auto;scrollbar-width:none}
.screener .sc-tab{flex:1 0 auto;padding-inline:8px}
@media(max-height:620px){.screener :deep(.field){height:32dvh}
.screener :deep(.zone){max-width:55cqh}
.screener.typing :deep(.field){height:30%}
}
@media (prefers-color-scheme:dark) {.screener {--accent:#f19e9f;--accent-soft:#f19e9f1f}}
.screener button:disabled {opacity:.55}
.sc-sheet {position:relative;margin-top:-16px;padding:6px 5% 20px;border-radius:20px 20px 0 0;background:var(--bg-surface)}
.sc-expand {display:block;width:100%;min-height:44px;margin-bottom:8px;color:var(--accent);font-weight:600;font-size:14px;border-top:1px solid var(--border-subtle)}
.screener .bottom-bar {max-width:462px;margin:auto;gap:8px}
.screener .sc-go {flex:1;white-space:nowrap;font-size:15px;padding:0 6px}
.screener .sc-go.btn--primary {background:#852c36;border-color:#852c36;color:white}
.sc-source {overflow-wrap:anywhere}
.sc-source summary {cursor:pointer}
@media(min-width:600px){.screener {border-radius:22px;overflow:clip}}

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
  margin-bottom: 0;
}
.sc-date{font-size:11px;color:var(--text-secondary);margin-right:auto;margin-left:12px}
.sc-title span{font-size:13px;color:var(--accent);padding:2px 6px;border-radius:6px;background:var(--accent-soft)}
.sc-title {
  font-size: 16px;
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
  min-width:44px;
  font-weight:600;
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

.sc-go {
  padding: 0 var(--s-3);
}
</style>
