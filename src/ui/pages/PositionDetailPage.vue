<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import NoticeBar from '../components/NoticeBar.vue'
import Num from '../components/Num.vue'
import EmptyState from '../components/EmptyState.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useMarketStore } from '../../stores/market'
import { usePortfolioStore } from '../../stores/portfolio'
import { useWatchStore } from '../../stores/watch'
import { useToast } from '../../composables/useToast'
import { formatMoney, formatPrice } from '../../core/money'

const props = defineProps<{ code: string }>()
const router = useRouter()
const market = useMarketStore()
const portfolio = usePortfolioStore()
const watch = useWatchStore()
const toast = useToast()

const stock = computed(() => market.stockOf(props.code))
const quote = computed(() => market.quoteOf(props.code))
const position = computed(() => portfolio.positionOf(props.code))
const valuation = computed(() => portfolio.rows.find((r) => r.code === props.code)?.valuation ?? null)
const trades = computed(() => portfolio.tradesOf(props.code).sort((a, b) => (a.tradeDate < b.tradeDate ? 1 : -1)))
const pendingDelete = ref<string | null>(null)


async function confirmDelete() {
  if (!pendingDelete.value) return
  await portfolio.deleteTrade(pendingDelete.value)
  toast.info('已删除这条成交记录')
  pendingDelete.value = null
  void market.refreshFast()
}

const rule = computed(() => watch.ruleOf(props.code))
</script>

<template>
  <main class="page">
    <PageHeader :title="`${stock?.name ?? code} ${code}`">
      <button type="button" @click="router.push(`/alert/${code}`)">设置止盈止损</button>
    </PageHeader>
    <p class="as-of num" v-if="market.quoteTimeLabel">{{ market.quoteTimeLabel }} · 腾讯</p>

    <NoticeBar v-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />
    <NoticeBar v-if="valuation && valuation.qty > 0 && quote?.suspended" kind="warning" text="该股票当前停牌，持仓盈亏按最近一次成交价计算。" />

    <section v-if="position && valuation" class="section" aria-label="持仓数据">
      <div class="hero">
        <Num :value="quote?.price ?? null" kind="price" sign="none" class="hero__price" />
        <Num :value="quote?.changePct ?? null" kind="signedPct" />
      </div>
      <dl class="kv">
        <div class="kv__row"><dt>持仓数量</dt><dd class="num">{{ valuation.qty }} 股</dd></div>
        <div class="kv__row"><dt>平均成本</dt><dd><Num :value="valuation.avgCost" kind="plain" :digits="3" sign="none" /></dd></div>
        <div class="kv__row"><dt>持仓成本</dt><dd><Num :value="valuation.costTotal" kind="money" sign="none" /></dd></div>
        <div class="kv__row"><dt>持股价值</dt><dd><Num :value="valuation.marketValue" kind="money" sign="none" /></dd></div>
        <div class="kv__row"><dt>持仓盈亏</dt><dd><Num :value="valuation.unrealized" kind="signedMoney" /> <Num :value="valuation.unrealizedPct" kind="signedPct" /></dd></div>
        <div class="kv__row"><dt>当日盈亏</dt><dd><Num :value="valuation.dayPnl" kind="signedMoney" /></dd></div>
        <div class="kv__row"><dt>已实现盈亏</dt><dd><Num :value="valuation.realized" kind="signedMoney" /></dd></div>
        <div class="kv__row">
          <dt>止盈止损规则</dt>
          <dd>
            <button type="button" class="link" @click="router.push(`/alert/${code}`)">{{ rule ? (rule.kind === 1 ? '价格区间模式 · 修改' : '盈亏比例模式 · 修改') : '未设置 · 去设置' }}</button>
          </dd>
        </div>
      </dl>
      <p v-if="valuation.qty === 0" class="tertiary cleared">该股票已清仓，历史成交记录保留在下方；止盈止损规则可继续保留或删除。</p>
    </section>

    <section class="section" aria-label="成交记录">
      <div class="section-title">
        <h2>成交记录 <small>{{ trades.length }} 笔</small></h2>
        <button type="button" class="add-btn" @click="router.push(`/trade/new?code=${code}&side=${valuation && valuation.qty > 0 ? '2' : '1'}`)">添加成交</button>
      </div>
      <EmptyState
        v-if="!trades.length"
        title="没有成交记录"
        description="添加一笔买入或卖出后，这里会显示明细并重新计算持仓。"
        action-text="添加成交"
        @action="router.push(`/trade/new?code=${code}`)"
      />
      <div v-else class="rows">
        <div v-for="t in trades" :key="t.tradeId" class="trow">
          <div class="trow__main">
            <span class="trow__date num">{{ t.tradeDate }}</span>
            <span class="trow__side" :class="t.side === 1 ? 'up' : 'down'">{{ t.side === 1 ? '买入' : '卖出' }}</span>
            <span class="trow__qty num">{{ t.qty }} 股 @ {{ formatPrice(t.price) }}</span>
            <span class="trow__amount num">成交 {{ formatMoney(t.amount) }}<template v-if="t.commission + t.stampTax + t.transferFee"> · 费用 {{ formatMoney(t.commission + t.stampTax + t.transferFee) }}</template></span>
          </div>
          <div class="trow__actions">
            <button type="button" class="link" @click="router.push(`/trade/${t.tradeId}/edit`)">编辑</button>
            <button type="button" class="link link--danger" @click="pendingDelete = t.tradeId">删除</button>
          </div>
        </div>
      </div>
    </section>

    <ConfirmDialog
      :open="!!pendingDelete"
      title="删除这条成交记录？"
      message="删除后会立即重新计算平均成本、持仓盈亏和已实现盈亏。此操作不能撤销。"
      confirm-text="删除记录"
      @cancel="pendingDelete = null"
      @confirm="confirmDelete"
    />
  </main>
</template>

<style scoped>
.hero {
  display: flex;
  align-items: baseline;
  gap: var(--s-3);
  margin-bottom: var(--s-4);
}
.hero__price {
  font-size: var(--fs-30);
  font-weight: 600;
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
  min-height: 44px;
  align-items: center;
}
.kv__row dt {
  color: var(--text-secondary);
}
.kv__row dd {
  margin: 0;
  display: flex;
  gap: var(--s-2);
  align-items: baseline;
  font-weight: 600;
}
.cleared {
  margin-top: var(--s-2);
  font-size: var(--fs-12);
}
.link {
  color: var(--accent);
  min-height: var(--tap-min);
  font-weight: 500;
}
.link--danger {
  color: var(--danger);
}
.add-btn {
  min-height: var(--tap-min);
  color: var(--accent);
  font-size: var(--fs-15);
  font-weight: 600;
}
.trow {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.trow__main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.trow__date {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.trow__side {
  font-weight: 600;
}
.trow__qty {
  font-size: var(--fs-15);
}
.trow__amount {
  font-size: var(--fs-12);
  color: var(--text-secondary);
}
.trow__actions {
  display: flex;
  gap: var(--s-2);
}
</style>
