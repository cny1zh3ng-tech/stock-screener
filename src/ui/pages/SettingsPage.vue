<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import NoticeBar from '../components/NoticeBar.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import Toggle from '../components/Toggle.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useSettingsStore } from '../../stores/settings'
import { useMarketStore } from '../../stores/market'
import { useTemplateStore } from '../../stores/templates'
import { useToast } from '../../composables/useToast'
import { buildVersion, checkUpdate, updateStatus } from '../../update'
import { RANGE_FIELDS } from '../../core/screener'
import { FIELD_META } from '../../core/metrics'
import { unitOf } from '../hitting/model'
import { useScreenStore } from '../../stores/screen'
const screen = useScreenStore()

const router = useRouter()
const settings = useSettingsStore()
const market = useMarketStore()
const templates = useTemplateStore()
const toast = useToast()

const refreshingMarket = ref(false)
const syncingFinance = ref(false)
const clearing = ref(false)
const storage = ref<{ usage: number; quota: number } | null>(null)

onMounted(async () => {
  storage.value = await estimateStorage()
})

async function estimateStorage() {
  try {
    if (!navigator.storage?.estimate) return null
    const { usage = 0, quota = 0 } = await navigator.storage.estimate()
    return { usage, quota }
  } catch {
    return null
  }
}

const nearOptions = [
  { value: '1', label: '1%' },
  { value: '2', label: '2%' },
  { value: '3', label: '3%' },
  { value: '5', label: '5%' },
  { value: '10', label: '10%' },
]

function setNear(v: string) {
  void settings.update({ nearPct: Number(v) })
}

async function refreshMarket() {
  if (refreshingMarket.value) return
  refreshingMarket.value = true
  let ok = false
  try {
    ok = await market.refreshMarket()
  } finally {
    refreshingMarket.value = false
  }
  toast[ok ? 'success' : 'error'](ok ? market.quoteTimeLabel : market.error || '行情更新失败')
}

/** 同步进度文字，例如“正在同步财务报表（2026 三季报 资产负债表） 3/14” */
const syncProgressText = computed(() => {
  const p = market.progress
  if (!p) return ''
  return p.total > 1 ? `${p.label} ${p.done}/${p.total}` : p.label
})

async function syncFinance() {
  if (syncingFinance.value) return
  syncingFinance.value = true
  try {
    await market.syncFinance()
    if (market.lastFinanceError) toast.error(market.lastFinanceError)
    else toast.success('季度财务与三大报表已同步')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '同步失败，请稍后重试')
  } finally {
    syncingFinance.value = false
    market.progress = null
  }
}

async function checkPacks() {
  clearing.value = false
  await Promise.all([refreshMarket(), syncFinance()])
}

const storageLabel = computed(() => {
  if (!storage.value) return '—'
  const mb = (n: number) => (n / 1048576).toFixed(1)
  return `${mb(storage.value.usage)} MB / ${mb(storage.value.quota)} MB`
})

const dataStatus = computed(() => ({
  quote: market.quoteTimeLabel ? `${market.quoteTimeLabel}（${market.quoteSourceLabel || '来源未知'}）` : '尚未同步',
  finance: market.financeLatestReport ? `截至 ${market.financeLatestReport}` : '尚未同步',
  dividends: market.dividendReady ? `已就绪（${market.dividendGeneratedAt ?? '未知'}）` : '数据准备中',
  sw: market.swReady ? '已就绪' : '数据准备中',
}))
</script>

<template>
  <main class="page page--tab settings">
    <header class="st-head">
      <h1 class="st-title">设置</h1>
    </header>

    <h2 class="group-label">好球区　{{ buildVersion }}</h2>
    <button type="button" class="row" @click="checkUpdate()">
      <span class="row__main"><span class="row__title">检查应用更新</span><span class="row__sub">{{ updateStatus || '联网打开时自动检查' }}</span></span>
    </button>
    <h2 class="group-label">每日收盘与财报</h2>
    <button type="button" class="row" :disabled="refreshingMarket" @click="refreshMarket">
      <span class="row__main"><span class="row__title">{{ refreshingMarket ? '检查中…' : '刷新收盘行情' }}</span><span class="row__sub">{{ dataStatus.quote }}</span></span>
    </button>
    <button type="button" class="row" :disabled="syncingFinance || market.financeSyncing" @click="syncFinance">
      <span class="row__main"><span class="row__title">{{ market.financeSyncing ? (syncProgressText || '正在校验…') : '更新财务' }}</span><span class="row__sub">报告期 {{ market.financeLatestReport || '—' }} · 数据包 {{ market.financeSyncDate || '—' }}</span></span>
    </button>
    <p class="field__hint">交易日盘后发布收盘数据。首次安装附带财报和分红，之后由你手动更新。更新失败时保留原包和日期。</p>
    <NoticeBar v-if="market.lastFinanceError" kind="warning" :text="market.lastFinanceError" />

    <h2 class="group-label">提醒</h2>
    <div class="st-row">
      <span class="st-row__label">“即将进入”默认阈值</span>
      <SegmentedControl :options="nearOptions" :model-value="String(settings.settings.nearPct)" aria-label="即将进入阈值" @update:model-value="setNear" />
    </div>
    <p class="field__hint">距止盈/止损区间在该范围内时提示“即将进入”。已保存的规则可在各自的规则页单独调整。</p>

    <h2 class="group-label">筛选</h2>
    <Toggle
      :model-value="settings.settings.excludeSuspended"
      label="默认排除停牌股"
      description="筛选器中的开关初始值"
      @update:model-value="settings.update({ excludeSuspended: $event })"
    />
    <Toggle
      :model-value="settings.settings.excludeNew"
      label="默认排除上市不满一年的股票"
      description="筛选器中的开关初始值"
      @update:model-value="settings.update({ excludeNew: $event })"
    />

    <h2 class="group-label">数据</h2>
    <dl class="kv">
      <div class="kv__row"><dt>行情</dt><dd class="num">{{ dataStatus.quote }}</dd></div>
      <div class="kv__row"><dt>ROE 覆盖</dt><dd class="num">{{ screen.coverage.roe }} / {{ market.snapshot?.n ?? 0 }}</dd></div>
      <div class="kv__row"><dt>季度财务</dt><dd class="num">{{ dataStatus.finance }}</dd></div>
      <div class="kv__row"><dt>分红汇总</dt><dd class="num">{{ dataStatus.dividends }}</dd></div>
      <div class="kv__row"><dt>申万行业映射</dt><dd class="num">{{ dataStatus.sw }}</dd></div>
      <div class="kv__row"><dt>本地存储占用</dt><dd class="num">{{ storageLabel }}</dd></div>
      <div class="kv__row">
        <dt>持久化存储</dt>
        <dd class="num">{{ market.persistedStorage === null ? '—' : market.persistedStorage ? '已获取' : '未获取（系统可能在空间不足时回收数据）' }}</dd>
      </div>
    </dl>
    <details class="coverage">
      <summary>查看 {{ RANGE_FIELDS.length }} 项指标覆盖情况</summary>
      <p class="field__hint">每项显示可用数和缺失数。缺少报表、分母无效或没有相应行情时会显示缺失，不会当作 0 参与筛选。</p>
      <dl class="kv">
        <div v-for="f in RANGE_FIELDS" :key="f" class="kv__row">
          <dt>{{ FIELD_META[f].label }} · {{ unitOf(f) }}</dt>
          <dd class="num">{{ screen.coverage[f] || '—' }} · 缺 {{ (market.snapshot?.n || 0)-screen.coverage[f] }}</dd>
        </div>
      </dl>
    </details>
    <NoticeBar
      v-if="market.persistedStorage === false"
      kind="warning"
      text="未能申请持久化存储：iPhone 存储空间不足时，本地数据可能被系统清除。请妥善保存成交记录。"
    />
    <button type="button" class="row" @click="router.push('/templates')">
      <span class="row__main"><span class="row__title">筛选模板</span><span class="row__sub num">{{ templates.list.length }} 个</span></span>
      <span class="chev" aria-hidden="true">›</span>
    </button>
    <button type="button" class="row" @click="clearing = true">
      <span class="row__main"><span class="row__title danger-text">同时检查两个数据包</span></span>
    </button>

    <h2 class="group-label">数据来源与免责声明</h2>
    <div class="legal">
      <p>行情使用腾讯收盘数据。季报、三大报表和分红来自东方财富数据中心。申万行业使用已有静态映射。60 日涨幅暂缺，上市日期、东财行业、概念和地域仅在已有缓存时可用。</p>
      <p>股息支付率、ROE(TTM) 为按公式计算的指标，口径见各指标的 ⓘ 说明。东方财富与腾讯的接口都不是官方契约，字段或分页规则可能变化，数据可能延迟或缺失。</p>
      <p>本应用仅做数据筛选与盈亏计算，不提供任何投资建议；据此操作，风险自负。</p>
      <p class="tertiary">{{ buildVersion }} · 仅本机存储，不上传任何个人数据</p>
    </div>

    <ConfirmDialog
      :open="clearing"
      title="同时更新行情和财务？"
      message="检查并下载有新版本的数据包，自选、成交记录、提醒与模板保持不变。"
      confirm-text="更新数据"
      @cancel="clearing = false"
      @confirm="checkPacks"
    />
  </main>
</template>

<style scoped>
.coverage summary{font-size:14px;cursor:pointer;color:var(--accent);padding:14px 0}
.coverage .kv__row{font-size:12px}
.st-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--s-2);
}
.st-title {
  font-size: var(--fs-24);
  font-weight: 700;
  margin: 0;
}
.st-row {
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.st-row__label {
  display: block;
  font-weight: 500;
  margin-bottom: var(--s-2);
}
.kv {
  margin: 0 0 var(--s-2);
}
.kv__row {
  display: flex;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
  align-items: baseline;
}
.kv__row dt {
  color: var(--text-secondary);
}
.kv__row dd {
  margin: 0;
  text-align: right;
}
.chev {
  color: var(--text-tertiary);
  font-size: var(--fs-24);
  line-height: 1;
}
.danger-text {
  color: var(--danger);
}
.legal {
  font-size: var(--fs-12);
  color: var(--text-secondary);
  line-height: 1.6;
  padding-top: var(--s-2);
  border-top: 1px solid var(--border-subtle);
}
.legal p {
  margin: 0 0 var(--s-2);
}
</style>
