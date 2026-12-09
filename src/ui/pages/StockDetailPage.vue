<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import NoticeBar from '../components/NoticeBar.vue'
import Num from '../components/Num.vue'
import InfoTip from '../components/InfoTip.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useMarketStore } from '../../stores/market'
import { useWatchStore } from '../../stores/watch'
import { usePortfolioStore } from '../../stores/portfolio'
import { useToast } from '../../composables/useToast'
import { fetchDividends } from '../../data/sources/eastmoney'
import { FIELD_META } from '../../core/metrics'
import { boardOf, resultRow } from '../../core/screener'
import { formatDate } from '../../core/money'

const props = defineProps<{ code: string }>()
const router = useRouter()
const market = useMarketStore()
const watch = useWatchStore()
const portfolio = usePortfolioStore()
const toast = useToast()

const row = computed(() => {
  const snap = market.snapshot
  if (!snap) return null
  const i = snap.index.get(props.code)
  return i === undefined ? null : resultRow(snap, i)
})
const index = computed(() => market.snapshot?.index.get(props.code) ?? -1)
const stock = computed(() => market.stockOf(props.code))
const quote = computed(() => market.quoteOf(props.code))
const indicator = computed(() => market.indicatorOf(props.code))
const board = computed(() => (market.snapshot && index.value >= 0 ? boardOf(market.snapshot, index.value) : null))
const inWatch = computed(() => watch.has(props.code))
const position = computed(() => portfolio.positionOf(props.code))
const dividends = computed(() => market.dividendsOf(props.code))

const missing = computed(() => !!market.snapshot && !row.value)

const dividendLoading = ref(false)
const dividendError = ref<string | null>(null)

onMounted(async () => {
  if (!dividends.value.length && stock.value) {
    dividendLoading.value = true
    try {
      const records = await fetchDividends(props.code)
      await market.mergeDividendsForCode(props.code, records)
      dividendError.value = null
    } catch {
      dividendError.value = '分红明细暂时无法获取，股息支付率可能显示为 —。'
    } finally {
      dividendLoading.value = false
    }
  }
})

const pendingRemoveWatch = ref(false)
const resyncing = ref(false)

/** 代码不在行情数据里：直接刷新全市场（快路径只更新自选与持仓，补不进新股票） */
async function resync() {
  resyncing.value = true
  await market.refreshMarket(true)
  resyncing.value = false
}

async function toggleWatch() {
  if (inWatch.value) {
    // 移出自选会一并删除止盈止损规则，先确认
    if (watch.ruleOf(props.code)) {
      pendingRemoveWatch.value = true
      return
    }
    await doRemoveWatch()
    return
  }
  await watch.add(props.code)
  toast.success('已加入自选')
  void market.refreshFast()
}

async function doRemoveWatch() {
  pendingRemoveWatch.value = false
  await watch.remove(props.code)
  toast.info('已从自选移除')
}

const fmtDate = (d: string | null) => d ?? '—'
const reportLabel = computed(() => indicator.value?.latestReport ?? '—')
</script>

<template>
  <main class="page detail">
    <PageHeader :title="stock ? `${stock.name} ${stock.code}` : code" />

    <NoticeBar v-if="missing" kind="error" text="行情数据中暂时没有这只股票。可能是代码不存在，或全市场行情尚未同步完成。" :action-text="resyncing ? '同步中…' : '重新同步'" @action="resync" />

    <template v-else-if="row && quote">
      <section class="hero">
        <div class="hero__price-line">
          <Num :value="quote.suspended ? null : quote.price" kind="price" sign="none" class="hero__price" />
          <span v-if="quote.suspended" class="chip">停牌</span>
          <span v-else class="hero__chg">
            <Num :value="quote.price !== null && quote.prevClose !== null ? (quote.price - quote.prevClose) / 10000 : null" kind="plain" :digits="2" />
            <Num :value="quote.changePct" kind="signedPct" class="hero__pct" />
          </span>
        </div>
        <p class="tertiary num hero__time">更新于 {{ market.quoteTimeLabel ?? '—' }} · {{ stock?.isSt ? 'ST' : '' }} {{ stock?.listDate ? `上市 ${formatDate(new Date(stock.listDate + 'T00:00:00').getTime())}` : '' }}</p>
      </section>

      <section class="section" aria-labelledby="d-metrics">
        <h2 id="d-metrics" class="section-title">指标</h2>
        <dl class="grid">
          <div class="grid__item">
            <dt>PE(TTM) <InfoTip title="PE(TTM)" :formula="FIELD_META.peTtm.formula" :source="FIELD_META.peTtm.source" :frequency="FIELD_META.peTtm.frequency" /></dt>
            <dd><Num :value="row.peTtm" kind="plain" :digits="1" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>股息支付率 <InfoTip title="股息支付率" :formula="FIELD_META.payout.formula" :source="FIELD_META.payout.source" :frequency="FIELD_META.payout.frequency" /></dt>
            <dd>
              <Num v-if="row.payout !== null" :value="row.payout" kind="pct" :digits="1" sign="none" />
              <span v-else-if="!market.dividendReady && !dividends.length" class="tertiary">数据准备中</span>
              <Num v-else :value="null" kind="plain" />
            </dd>
          </div>
          <div class="grid__item">
            <dt>ROE(TTM) <InfoTip title="ROE(TTM)" :formula="FIELD_META.roe.formula" :source="FIELD_META.roe.source" :frequency="FIELD_META.roe.frequency" /></dt>
            <dd><Num :value="row.roe" kind="pct" :digits="1" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>总市值</dt>
            <dd><Num :value="row.totalMv" kind="mv" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>换手率</dt>
            <dd><Num :value="row.turnover" kind="pct" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>量比</dt>
            <dd><Num :value="row.volumeRatio" kind="plain" :digits="2" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>60 日涨幅</dt>
            <dd><Num :value="row.chg60d" kind="signedPct" /></dd>
          </div>
          <div class="grid__item">
            <dt>股息率</dt>
            <dd><Num :value="indicator?.divYield" kind="pct" :digits="1" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>近 12 月每股派息</dt>
            <dd><Num :value="indicator?.dpsTtm" kind="price" :digits="3" sign="none" /></dd>
          </div>
          <div class="grid__item">
            <dt>净利润同比（报告期累计）</dt>
            <dd><Num :value="indicator?.npReportYoy" kind="signedPct" :digits="1" /></dd>
          </div>
          <div class="grid__item">
            <dt>营收同比（报告期累计）</dt>
            <dd><Num :value="indicator?.revReportYoy" kind="signedPct" :digits="1" /></dd>
          </div>
          <div class="grid__item">
            <dt>依据报告期</dt>
            <dd class="num">{{ reportLabel }}</dd>
          </div>
        </dl>
      </section>

      <section class="section" aria-labelledby="d-board">
        <h2 id="d-board" class="section-title">归属</h2>
        <dl class="kv">
          <div class="kv__row"><dt>申万一级行业</dt><dd>{{ board?.sw ?? '—' }}</dd></div>
          <div class="kv__row"><dt>东财行业</dt><dd>{{ board?.em ?? '—' }}</dd></div>
          <div class="kv__row"><dt>地域</dt><dd>{{ board?.region ?? '—' }}</dd></div>
        </dl>
        <div v-if="board?.concepts?.length" class="chip-row chips">
          <span v-for="c in board.concepts" :key="c" class="chip">{{ c }}</span>
        </div>
      </section>

      <section class="section" aria-labelledby="d-tags">
        <h2 id="d-tags" class="section-title">标签</h2>
        <p class="tertiary reserved">标签功能（规则标签与手动标签）将在下一步提供，此区块已预留。</p>
      </section>

      <section class="section" aria-labelledby="d-pe">
        <h2 id="d-pe" class="section-title">历史分位</h2>
        <p class="tertiary reserved">PE(TTM) 历史分位将在下一步提供，此区块已预留。</p>
      </section>

      <section class="section" aria-labelledby="d-div">
        <h2 id="d-div" class="section-title">近期分红</h2>
        <NoticeBar v-if="dividendError" kind="warning" :text="dividendError" />
        <p v-else-if="dividendLoading" class="tertiary">正在获取分红明细…</p>
        <p v-else-if="!dividends.length" class="tertiary">近 12 个月没有已实施的分红。</p>
        <table v-else class="tbl">
          <thead>
            <tr><th>除权除息日</th><th>每股税前派息</th></tr>
          </thead>
          <tbody>
            <tr v-for="d in dividends.slice(0, 8)" :key="`${d.reportDate}-${d.exDate}`">
              <td class="num">{{ fmtDate(d.exDate) }}</td>
              <td class="num"><Num :value="d.dpsPretax !== null ? Math.round(d.dpsPretax * 10000) : null" kind="price" :digits="3" sign="none" /></td>
            </tr>
          </tbody>
        </table>
      </section>

      <div v-if="position && position.qty > 0" class="section">
        <h2 class="section-title">我的持仓</h2>
        <p class="hold-line num">数量 {{ position.qty }} 股 · 平均成本 <Num :value="position.costTotal / position.qty / 100" kind="plain" :digits="3" sign="none" /> 元</p>
      </div>

      <div class="bottom-bar">
        <button type="button" class="btn" @click="toggleWatch">{{ inWatch ? '移出自选' : '加入自选' }}</button>
        <button type="button" class="btn btn--primary" @click="router.push(`/alert/${code}`)">设置止盈止损</button>
        <button type="button" class="btn" @click="router.push(`/trade/new?code=${code}`)">添加持仓</button>
      </div>
    </template>

    <div v-else class="section" aria-busy="true">
      <div class="skeleton skeleton--num"></div>
      <div class="skeleton skeleton--text"></div>
      <div class="skeleton skeleton--text"></div>
      <p class="tertiary">正在读取 {{ code }} 的行情与指标…</p>
    </div>

    <ConfirmDialog
      :open="pendingRemoveWatch"
      title="移出自选？"
      :message="`${stock?.name ?? code} 已设置止盈止损规则，移出自选会一并删除该规则，主页不再提醒。`"
      confirm-text="移出并删除规则"
      @cancel="pendingRemoveWatch = false"
      @confirm="doRemoveWatch"
    />
  </main>
</template>

<style scoped>
.detail {
  padding-bottom: calc(80px + var(--safe-bottom));
}
.hero {
  margin-bottom: var(--s-5);
}
.hero__price-line {
  display: flex;
  align-items: baseline;
  gap: var(--s-3);
  flex-wrap: wrap;
}
.hero__price {
  font-size: var(--fs-30);
  font-weight: 600;
}
.hero__chg {
  display: inline-flex;
  gap: var(--s-2);
  font-size: var(--fs-15);
}
.hero__time {
  margin: var(--s-1) 0 0;
  font-size: var(--fs-12);
}
.grid {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: var(--s-4);
}
.grid__item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s-2);
  padding: var(--s-2) 0;
  border-bottom: 1px solid var(--border-subtle);
  min-height: 44px;
}
.grid__item dt {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  color: var(--text-secondary);
  font-size: var(--fs-12);
}
.grid__item dt :deep(.tip) {
  min-height: 0;
}
.grid__item dd {
  margin: 0;
  font-size: var(--fs-15);
  font-weight: 600;
  white-space: nowrap;
}
.kv {
  margin: 0;
}
.kv__row {
  display: flex;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.kv__row dt {
  color: var(--text-secondary);
}
.kv__row dd {
  margin: 0;
  text-align: right;
}
.chips {
  margin-top: var(--s-3);
}
.reserved {
  padding: var(--s-3) 0;
  border-top: 1px dashed var(--border-strong);
  border-bottom: 1px dashed var(--border-strong);
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-15);
}
.tbl th {
  text-align: left;
  font-weight: 500;
  color: var(--text-tertiary);
  font-size: var(--fs-12);
  padding: var(--s-2) 0;
  border-bottom: 1px solid var(--border-strong);
}
.tbl td {
  padding: var(--s-2) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.hold-line {
  margin: 0;
}
</style>
