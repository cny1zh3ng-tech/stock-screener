<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import EmptyState from '../components/EmptyState.vue'
import NoticeBar from '../components/NoticeBar.vue'
import Num from '../components/Num.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useMarketStore } from '../../stores/market'
import { useWatchStore } from '../../stores/watch'
import { usePortfolioStore } from '../../stores/portfolio'
import { useTemplateStore } from '../../stores/templates'
import { useAlerts } from '../../composables/useAlerts'
import { useToast } from '../../composables/useToast'
import { alertDistanceText, alertTitle, type AlertEvent } from '../../core/alerts'

const router = useRouter()
const market = useMarketStore()
const watch = useWatchStore()
const portfolio = usePortfolioStore()
const templates = useTemplateStore()
const { events } = useAlerts()
const toast = useToast()

const nameOf = (code: string) => market.stockOf(code)?.name ?? code

const preview = computed(() =>
  watch.items
    .slice(0, 5)
    .map((w) => {
      const q = market.quoteOf(w.code)
      return { code: w.code, name: nameOf(w.code), price: q?.price ?? null, changePct: q?.changePct ?? null, suspended: q?.suspended ?? false }
    }),
)

const dataLabel = computed(() => {
  const parts: string[] = []
  parts.push(market.quoteTimeLabel ? `行情更新于 ${market.quoteTimeLabel}（${market.quoteSourceLabel || '来源未知'}）` : '行情尚未更新')
  parts.push(market.financeLatestReport ? `财务数据截至 ${market.financeLatestReport}` : '财务数据尚未同步')
  return parts.join(' · ')
})

const closedRule = ref<AlertEvent | null>(null)

const refreshing = ref(false)

/** 右上角“刷新”：更新全市场行情，并补做当天还没做过的财务同步 */
async function refreshNow() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const ok = await market.refreshNow()
    if (!ok) toast.error(market.error || '行情更新失败，请稍后重试')
    else if (market.lastFinanceError) toast.error(market.lastFinanceError)
    else toast.success(market.quoteTimeLabel ? `行情已更新（${market.quoteTimeLabel}）` : '行情已更新')
  } catch (err) {
    // 任何意外都不能让按钮停在“刷新中…”
    toast.error(err instanceof Error ? err.message : '刷新失败，请稍后重试')
  } finally {
    refreshing.value = false
  }
}

const progressText = computed(() => {
  const p = market.progress
  // 用户点的“刷新”，或应用在后台自动同步财务时，都显示进度
  if (!p || (!refreshing.value && !market.financeSyncing)) return null
  return p.total > 1 ? `${p.label} ${p.done}/${p.total}` : p.label
})

async function applyTemplateAndGo(id: string) {
  await templates.apply(id)
  router.push('/results')
}

onMounted(() => {
  void market.refreshFast()
})
</script>

<template>
  <main class="page page--tab">
    <header class="home-head">
      <h1 class="home-title">选股器</h1>
      <div class="home-head__side">
        <span class="home-time num" aria-live="polite">{{ market.quoteTimeLabel ? `行情更新于 ${market.quoteTimeLabel} · ${market.quoteSourceLabel || '来源未知'}` : '尚未更新' }}</span>
        <button type="button" class="btn btn--sm home-refresh" :disabled="refreshing" aria-label="刷新行情与财务数据" @click="refreshNow">
          {{ refreshing ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </header>

    <NoticeBar v-if="progressText" kind="info" :text="progressText" />
    <NoticeBar v-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />
    <NoticeBar v-else-if="market.lastFinanceError" kind="warning" :text="market.lastFinanceError" action-text="重试" @action="refreshNow" />
    <NoticeBar v-else-if="market.sourceNotice" :kind="market.coolingDown ? 'warning' : 'info'" :text="market.sourceNotice" />
    <NoticeBar v-else-if="market.staticPackStale" kind="warning" :text="`分红数据生成于 ${market.dividendGeneratedAt ?? '未知'}，已超过 14 天，请在电脑上重新运行静态数据脚本`" />

    <!-- ① 止盈止损提示 -->
    <section class="section" aria-labelledby="alert-title">
      <h2 id="alert-title" class="section-title">
        提醒
        <small>{{ events.length ? `${events.length} 条` : '' }}</small>
      </h2>
      <EmptyState
        v-if="!events.length"
        title="暂无提醒"
        description="给自选或持仓的股票设置止盈止损区间后，价格进入或接近区间时会显示在这里。"
        action-text="去设置止盈止损"
        @action="router.push(watch.items.length ? '/watchlist' : '/portfolio')"
      />
      <div v-else class="alerts">
        <div v-for="e in events" :key="e.ruleId" class="alert-card" :class="[`alert-card--${e.zone}`, `alert-card--${e.status}`]">
          <button type="button" class="alert-card__main" @click="router.push(`/stock/${e.code}`)">
            <span class="alert-card__top">
              <span class="alert-card__name">{{ nameOf(e.code) }} <span class="num alert-card__code">{{ e.code }}</span></span>
              <Num :value="market.quoteOf(e.code)?.changePct" kind="signedPct" sign="none" />
            </span>
            <span class="alert-card__bottom">
              <span class="alert-card__status">{{ alertTitle(e) }}</span>
              <span class="num alert-card__zone">{{ e.zoneLabel }}</span>
              <span v-if="alertDistanceText(e)" class="num alert-card__dist">{{ alertDistanceText(e) }}</span>
            </span>
          </button>
          <div class="alert-card__actions">
            <button type="button" class="alert-card__action" @click="router.push(`/alert/${e.code}`)">编辑规则</button>
            <button type="button" class="alert-card__action" @click="closedRule = e">关闭此条提示</button>
          </div>
        </div>
      </div>
    </section>

    <!-- ② 持仓汇总 -->
    <section class="section" aria-labelledby="hold-title">
      <h2 id="hold-title" class="section-title">持仓</h2>
      <EmptyState
        v-if="!portfolio.openRows.length"
        title="还没有持仓"
        description="添加一笔买入，开始记录平均成本、持仓盈亏和当日盈亏。"
        action-text="添加持仓"
        @action="router.push('/trade/new')"
      />
      <button v-else type="button" class="hold" @click="router.push('/portfolio')">
        <div class="hold__item">
          <span class="hold__label">总市值</span>
          <Num :value="portfolio.summary.totalMarketValue" kind="money" sign="none" />
        </div>
        <div class="hold__item">
          <span class="hold__label">总盈亏</span>
          <Num :value="portfolio.summary.totalUnrealized" kind="signedMoney" />
          <Num :value="portfolio.summary.totalUnrealizedPct" kind="signedPct" />
        </div>
        <div class="hold__item">
          <span class="hold__label">当日盈亏</span>
          <Num :value="portfolio.summary.totalDayPnl" kind="signedMoney" />
        </div>
      </button>
    </section>

    <!-- ③ 筛选入口 -->
    <section class="section" aria-labelledby="screen-title">
      <h2 id="screen-title" class="section-title">筛选</h2>
      <button type="button" class="btn btn--primary btn--block screen-cta" @click="router.push('/screen')">开始筛选</button>
      <div v-if="templates.recent.length" class="templates">
        <span class="tertiary templates__label">最近模板</span>
        <div class="chip-row">
          <button v-for="t in templates.recent" :key="t.templateId" type="button" class="chip" @click="applyTemplateAndGo(t.templateId)">
            {{ t.name }} <span class="num">{{ t.useCount }}</span>
          </button>
        </div>
      </div>
    </section>

    <!-- ④ 自选预览 -->
    <section class="section" aria-labelledby="watch-title">
      <h2 id="watch-title" class="section-title">
        自选
        <button v-if="watch.items.length" type="button" class="link-btn" @click="router.push('/watchlist')">查看全部 ›</button>
      </h2>
      <EmptyState
        v-if="!watch.items.length"
        title="还没有自选股票"
        description="去筛选结果里挑一只，点「加入自选」；也可以在自选页按代码或名称搜索添加。"
        action-text="去筛选"
        @action="router.push('/screen')"
      />
      <div v-else class="rows">
        <button v-for="w in preview" :key="w.code" type="button" class="row" @click="router.push(`/stock/${w.code}`)">
          <span class="row__main">
            <span class="row__title">{{ w.name }} <span class="num row__code">{{ w.code }}</span></span>
            <span v-if="watch.ruleOf(w.code)" class="row__sub">已设置止盈止损</span>
          </span>
          <span class="row__aside">
            <Num :value="w.price" kind="price" sign="none" />
            <Num :value="w.changePct" kind="signedPct" />
          </span>
        </button>
      </div>
    </section>

    <p class="data-status num" :class="{ 'data-status--warn': market.quoteTime === null }">{{ dataLabel }}</p>

    <ConfirmDialog
      :open="!!closedRule"
      title="关闭此条提示？"
      :message="`关闭后将删除 ${closedRule ? nameOf(closedRule.code) : ''} 的止盈止损规则，不再在主页提醒。你可以随时重新设置。`"
      confirm-text="关闭提示"
      @cancel="closedRule = null"
      @confirm="watch.deleteRule(closedRule!.ruleId).then(() => (closedRule = null))"
    />
  </main>
</template>

<style scoped>
.home-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s-3);
  margin-bottom: var(--s-5);
}
.home-head__side {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  min-width: 0;
}
.home-refresh {
  flex-shrink: 0;
}
.home-title {
  font-size: var(--fs-24);
  font-weight: 700;
  margin: 0;
}
.home-time {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  white-space: nowrap;
}
.link-btn {
  min-height: var(--tap-min);
  color: var(--accent);
  font-size: var(--fs-12);
  font-weight: 500;
}
.alerts {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}
.alert-card {
  border-radius: var(--radius-card);
  overflow: hidden;
  transition: opacity var(--dur-micro) var(--ease);
}
.alert-card--inside.alert-card--take_profit {
  background: var(--up);
  color: var(--text-on-color);
}
.alert-card--inside.alert-card--stop_loss {
  background: var(--down);
  color: var(--text-on-color);
}
.alert-card--near.alert-card--take_profit {
  background: var(--up-soft);
  color: var(--up);
  border: 1.5px solid var(--up);
}
.alert-card--near.alert-card--stop_loss {
  background: var(--down-soft);
  color: var(--down);
  border: 1.5px solid var(--down);
}
.alert-card__main {
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
  width: 100%;
  text-align: left;
  color: inherit;
  padding: var(--s-3) var(--s-4);
}
.alert-card__top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--s-3);
}
.alert-card__name {
  font-weight: 600;
}
.alert-card__code {
  font-size: var(--fs-12);
  opacity: 0.85;
  margin-left: var(--s-1);
}
.alert-card__bottom {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
  align-items: baseline;
  font-size: var(--fs-12);
}
.alert-card__status {
  font-size: var(--fs-15);
  font-weight: 600;
}
.alert-card__actions {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  border-top: 1px solid oklch(1 0 0 / 0.18);
}
.alert-card__action {
  min-height: var(--tap-min);
  font-size: var(--fs-12);
  color: inherit;
  font-weight: 500;
}
.alert-card__action + .alert-card__action {
  border-left: 1px solid oklch(1 0 0 / 0.18);
}
.alert-card--near .alert-card__actions {
  border-top-color: var(--border-subtle);
}
.alert-card--near .alert-card__action + .alert-card__action {
  border-left-color: var(--border-subtle);
}
.hold {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--s-3);
  width: 100%;
  text-align: left;
  padding: var(--s-4) 0;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
}
.hold__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--fs-19);
}
.hold__label {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.templates {
  margin-top: var(--s-3);
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}
.templates__label {
  font-size: var(--fs-12);
}
.row__code {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  margin-left: var(--s-1);
}
.data-status {
  margin: var(--s-5) 0 0;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  text-align: center;
}
.data-status--warn {
  color: var(--warning);
}
</style>
