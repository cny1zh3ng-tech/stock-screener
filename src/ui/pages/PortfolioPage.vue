<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import Num from '../components/Num.vue'
import EmptyState from '../components/EmptyState.vue'
import NoticeBar from '../components/NoticeBar.vue'
import SkeletonList from '../components/SkeletonList.vue'
import { useMarketStore } from '../../stores/market'
import { usePortfolioStore } from '../../stores/portfolio'

const router = useRouter()
const market = useMarketStore()
const portfolio = usePortfolioStore()

const nameOf = (code: string) => market.stockOf(code)?.name ?? code
const summary = computed(() => portfolio.summary)

const openRows = computed(() =>
  portfolio.openRows.map((r) => {
    const q = market.quoteOf(r.code)
    return { ...r, name: nameOf(r.code), price: q?.price ?? null, changePct: q?.changePct ?? null, suspended: q?.suspended ?? false }
  }),
)
</script>

<template>
  <main class="page page--tab">
    <header class="pf-head">
      <h1 class="pf-title">持仓</h1>
      <button type="button" class="btn btn--primary btn--sm" @click="router.push('/trade/new')">添加持仓</button>
    </header>
    <p class="as-of num" v-if="market.quoteTimeLabel">{{ market.quoteTimeLabel }} · 腾讯</p>

    <NoticeBar v-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />
    <NoticeBar v-if="summary.staleQuoteCount > 0" kind="warning" :text="`${summary.staleQuoteCount} 只持仓股暂时没有行情，盈亏可能不准确。可稍后重试刷新。`" />

    <EmptyState
      v-if="!portfolio.trades.length"
      title="还没有持仓记录"
      description="按笔录入买入或卖出，应用会计算平均成本、持仓盈亏、当日盈亏和已实现盈亏。"
      action-text="添加持仓"
      @action="router.push('/trade/new')"
    />
    <template v-else>
      <section class="summary" aria-label="持仓汇总">
        <div class="summary__item">
          <span class="summary__label">总市值</span>
          <Num :value="summary.totalMarketValue" kind="money" sign="none" />
        </div>
        <div class="summary__item">
          <span class="summary__label">总盈亏</span>
          <Num :value="summary.totalUnrealized" kind="signedMoney" />
          <Num :value="summary.totalUnrealizedPct" kind="signedPct" class="summary__sub" />
        </div>
        <div class="summary__item">
          <span class="summary__label">当日盈亏</span>
          <Num :value="summary.totalDayPnl" kind="signedMoney" />
        </div>
      </section>

      <div v-if="!market.snapshot" aria-busy="true"><SkeletonList :rows="4" /></div>
      <section v-else class="section">
        <h2 class="section-title">持仓中 <small>{{ openRows.length }} 只</small></h2>
        <p v-if="!openRows.length" class="tertiary empty-line">当前没有未清仓的股票，已清仓记录见下方。</p>
        <div v-else class="rows">
          <button v-for="r in openRows" :key="r.code" type="button" class="row" @click="router.push(`/portfolio/${r.code}`)">
            <span class="row__main">
              <span class="row__title">{{ r.name }} <span class="num row__code">{{ r.code }}</span><span v-if="r.suspended" class="chip">停牌</span></span>
              <span class="row__sub num">
                数量 {{ r.valuation.qty }} 股 · 成本 <Num :value="r.valuation.avgCost" kind="plain" :digits="3" sign="none" />
              </span>
            </span>
            <span class="row__aside">
              <Num :value="r.valuation.unrealized" kind="signedMoney" />
              <Num :value="r.valuation.unrealizedPct" kind="signedPct" />
              <Num :value="r.valuation.dayPnl" kind="signedMoney" class="row__small" />
            </span>
          </button>
        </div>
      </section>

      <section v-if="portfolio.closedRows.length" class="section">
        <h2 class="section-title">已清仓 <small>{{ portfolio.closedRows.length }} 只</small></h2>
        <div class="rows">
          <button v-for="r in portfolio.closedRows" :key="r.code" type="button" class="row" @click="router.push(`/portfolio/${r.code}`)">
            <span class="row__main">
              <span class="row__title">{{ nameOf(r.code) }} <span class="num row__code">{{ r.code }}</span></span>
              <span class="row__sub">查看成交记录</span>
            </span>
            <span class="row__aside">
              <span class="row__sub">已实现盈亏</span>
              <Num :value="r.valuation.realized" kind="signedMoney" />
            </span>
          </button>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.pf-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--s-3);
}
.pf-title {
  font-size: var(--fs-24);
  font-weight: 700;
  margin: 0;
}
.summary {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--s-3);
  padding: var(--s-4) 0;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  margin-bottom: var(--s-5);
}
.summary__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--fs-19);
  font-weight: 600;
}
.summary__label {
  font-size: var(--fs-12);
  font-weight: 400;
  color: var(--text-tertiary);
}
.summary__sub {
  font-size: var(--fs-12);
  font-weight: 400;
}
.row__code {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  margin-left: var(--s-1);
}
.row__small {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.empty-line {
  padding: var(--s-3) 0;
  font-size: var(--fs-12);
}
</style>
