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
import { db } from '../../data/db'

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

const refreshOptions = [
  { value: '1', label: '1 分钟' },
  { value: '5', label: '5 分钟' },
  { value: '15', label: '15 分钟' },
  { value: '30', label: '30 分钟' },
]

const nearOptions = [
  { value: '1', label: '1%' },
  { value: '2', label: '2%' },
  { value: '3', label: '3%' },
  { value: '5', label: '5%' },
  { value: '10', label: '10%' },
]

function setRefresh(v: string) {
  void settings.update({ refreshIntervalMin: Number(v) })
}

function setNear(v: string) {
  void settings.update({ nearPct: Number(v) })
}

async function refreshMarket() {
  if (refreshingMarket.value) return
  refreshingMarket.value = true
  let ok = false
  try {
    ok = await market.refreshMarket(true)
  } finally {
    refreshingMarket.value = false
  }
  toast[ok ? 'success' : 'error'](ok ? '行情已更新' : market.error || '行情更新失败')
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
    await market.syncFinance(true, false)
    if (market.lastFinanceError) toast.error(market.lastFinanceError)
    else toast.success('季度财务与三大报表已同步')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '同步失败，请稍后重试')
  } finally {
    syncingFinance.value = false
    market.progress = null
  }
}

async function clearCache() {
  clearing.value = false
  try {
    await db.transaction('rw', [db.quote, db.stock, db.fin_quarter, db.fin_statement, db.indicator, db.perf_log, db.error_log, db.meta], async () => {
      await Promise.all([db.quote.clear(), db.stock.clear(), db.fin_quarter.clear(), db.fin_statement.clear(), db.indicator.clear(), db.perf_log.clear(), db.error_log.clear()])
      await db.meta.bulkDelete(['quote_sync_time', 'quote_source', 'finance_sync_date', 'statement_sync_date', 'fin_latest_report', 'last_market_sync_error'])
    })
  } catch {
    toast.error('清除缓存失败，请重试')
    return
  }
  // 内存中的行情与财务快照无法逐项清空，直接重新加载应用：启动时会显示同步进度并重新拉取
  toast.info('已清除行情与财务缓存，正在重新同步')
  setTimeout(() => window.location.reload(), 600)
}

const storageLabel = computed(() => {
  if (!storage.value) return '—'
  const mb = (n: number) => (n / 1048576).toFixed(1)
  return `${mb(storage.value.usage)} MB / ${mb(storage.value.quota)} MB`
})

const dataStatus = computed(() => ({
  quote: market.quoteTimeLabel ? `今日 ${market.quoteTimeLabel}（${market.quoteSourceLabel || '来源未知'}）` : '尚未同步',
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

    <h2 class="group-label">行情</h2>
    <div class="st-row">
      <span class="st-row__label">行情刷新间隔</span>
      <SegmentedControl :options="refreshOptions" :model-value="String(settings.settings.refreshIntervalMin)" aria-label="行情刷新间隔" @update:model-value="setRefresh" />
    </div>
    <p class="field__hint">交易时段内，自选与持仓行情按此间隔自动刷新；全市场行情在进入筛选页且数据超过 5 分钟时自动刷新，也可以在主页右上角点“刷新”立即更新。季度财务与三大报表每天第一次打开时自动同步；分红汇总每月随应用更新。</p>
    <button type="button" class="row" :disabled="refreshingMarket" @click="refreshMarket">
      <span class="row__main"><span class="row__title">{{ refreshingMarket ? '正在更新全市场行情…' : '立即更新全市场行情' }}</span></span>
    </button>
    <button type="button" class="row" :disabled="syncingFinance" @click="syncFinance">
      <span class="row__main"><span class="row__title">{{ syncingFinance ? (syncProgressText || '正在同步季度财务…') : '立即同步季度财务' }}</span></span>
    </button>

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
      <div class="kv__row"><dt>季度财务</dt><dd class="num">{{ dataStatus.finance }}</dd></div>
      <div class="kv__row"><dt>分红汇总</dt><dd class="num">{{ dataStatus.dividends }}</dd></div>
      <div class="kv__row"><dt>申万行业映射</dt><dd class="num">{{ dataStatus.sw }}</dd></div>
      <div class="kv__row"><dt>本地存储占用</dt><dd class="num">{{ storageLabel }}</dd></div>
      <div class="kv__row">
        <dt>持久化存储</dt>
        <dd class="num">{{ market.persistedStorage === null ? '—' : market.persistedStorage ? '已获取' : '未获取（系统可能在空间不足时回收数据）' }}</dd>
      </div>
    </dl>
    <NoticeBar
      v-if="market.persistedStorage === false"
      kind="warning"
      text="未能申请持久化存储：iPhone 存储空间不足时，本地数据可能被系统清除。请定期导出备份（下一步提供）。"
    />
    <button type="button" class="row" @click="router.push('/templates')">
      <span class="row__main"><span class="row__title">筛选模板</span><span class="row__sub num">{{ templates.list.length }} 个</span></span>
      <span class="chev" aria-hidden="true">›</span>
    </button>
    <button type="button" class="row" disabled aria-disabled="true">
      <span class="row__main"><span class="row__title">标签管理</span><span class="row__sub">下一步提供</span></span>
    </button>
    <button type="button" class="row" disabled aria-disabled="true">
      <span class="row__main"><span class="row__title">备份与恢复</span><span class="row__sub">下一步提供</span></span>
    </button>
    <button type="button" class="row" @click="clearing = true">
      <span class="row__main"><span class="row__title danger-text">清除行情与财务缓存</span></span>
    </button>

    <h2 class="group-label">数据来源与免责声明</h2>
    <div class="legal">
      <p>行情主要来自东方财富公开接口；东方财富限制访问时，行情改用腾讯公开行情接口作为备用来源（腾讯不提供上市日期、60 日涨幅、行业与板块归属，这些数据沿用本地上次同步的值）。季度业绩、分红明细与 PE 历史来自东方财富公开接口；申万一级行业映射、交易日历与全市场分红汇总由电脑上的 python3 脚本生成并随应用托管。</p>
      <p>股息支付率、ROE(TTM) 为按公式计算的指标，口径见各指标的 ⓘ 说明。东方财富与腾讯的接口都不是官方契约，字段或分页规则可能变化，数据可能延迟或缺失。</p>
      <p>本应用仅做数据筛选与盈亏计算，不提供任何投资建议；据此操作，风险自负。</p>
      <p class="tertiary">应用版本 0.1.0 · 仅本机存储，不上传任何个人数据</p>
    </div>

    <ConfirmDialog
      :open="clearing"
      title="清除行情与财务缓存？"
      message="将删除已缓存的全市场行情、季度财务与日志，并立即重新同步（约 2–3 分钟）。自选、成交记录、止盈止损规则与模板不受影响。"
      confirm-text="清除并重新同步"
      @cancel="clearing = false"
      @confirm="clearCache"
    />
  </main>
</template>

<style scoped>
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
