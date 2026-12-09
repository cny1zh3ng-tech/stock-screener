<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import NoticeBar from '../components/NoticeBar.vue'
import Num from '../components/Num.vue'
import SkeletonList from '../components/SkeletonList.vue'
import StockSearch from '../components/StockSearch.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useMarketStore } from '../../stores/market'
import { useWatchStore } from '../../stores/watch'
import { useToast } from '../../composables/useToast'

const router = useRouter()
const market = useMarketStore()
const watch = useWatchStore()
const toast = useToast()

const adding = ref(false)
const editing = ref(false)
const pendingRemove = ref<string | null>(null)

const rows = computed(() =>
  watch.items.map((w) => {
    const s = market.stockOf(w.code)
    const q = market.quoteOf(w.code)
    return { code: w.code, name: s?.name ?? w.code, isSt: s?.isSt ?? false, price: q?.price ?? null, changePct: q?.changePct ?? null, suspended: q?.suspended ?? false, hasRule: !!watch.ruleOf(w.code) }
  }),
)

async function onPick(code: string) {
  if (watch.has(code)) {
    toast.info('这只股票已在自选里')
    return
  }
  await watch.add(code)
  toast.success('已加入自选')
  void market.refreshFast()
}

async function confirmRemove() {
  if (!pendingRemove.value) return
  await watch.remove(pendingRemove.value)
  toast.info('已从自选移除')
  pendingRemove.value = null
}
</script>

<template>
  <main class="page">
    <PageHeader title="自选">
      <button type="button" @click="adding = !adding">{{ adding ? '收起' : '添加' }}</button>
      <button v-if="watch.items.length" type="button" @click="editing = !editing">{{ editing ? '完成' : '编辑' }}</button>
    </PageHeader>

    <template v-if="adding">
      <StockSearch placeholder="输入代码或名称，点击结果加入自选" @select="onPick" />
      <p class="tertiary hint">按代码或名称搜索，点击搜索结果即可加入自选。需要先完成一次全市场行情同步。</p>
    </template>

    <NoticeBar v-if="market.error" kind="error" :text="market.error" :action-text="market.errorActionText" @action="market.retryLast()" />
    <NoticeBar v-else-if="market.sourceNotice" :kind="market.coolingDown ? 'warning' : 'info'" :text="market.sourceNotice" />

    <EmptyState
      v-if="!watch.items.length && !adding"
      title="还没有自选股票"
      description="去筛选结果里挑一只，点「加入自选」；或者点下面的按钮按代码或名称添加。"
      action-text="添加自选"
      @action="adding = true"
    />
    <div v-else-if="!market.snapshot" aria-busy="true">
      <SkeletonList :rows="5" />
    </div>
    <div v-else class="rows">
      <div v-for="r in rows" :key="r.code" class="wrow">
        <button type="button" class="row wrow__main" @click="router.push(`/stock/${r.code}`)">
          <span class="row__main">
            <span class="row__title">{{ r.name }} <span class="num row__code">{{ r.code }}</span><span v-if="r.isSt" class="chip chip--st">ST</span></span>
            <span class="row__sub">{{ r.hasRule ? '已设置止盈止损' : '未设置止盈止损' }}{{ r.suspended ? ' · 停牌' : '' }}</span>
          </span>
          <span class="row__aside">
            <Num :value="r.price" kind="price" sign="none" />
            <Num :value="r.changePct" kind="signedPct" />
          </span>
        </button>
        <button v-if="editing" type="button" class="btn btn--danger btn--sm wrow__remove" :aria-label="`移除 ${r.name}`" @click="pendingRemove = r.code">移除</button>
      </div>
    </div>

    <ConfirmDialog
      :open="!!pendingRemove"
      title="移除这只自选股票？"
      :message="pendingRemove ? `将从自选移除 ${rows.find((x) => x.code === pendingRemove)?.name ?? ''}，已设置的止盈止损规则会一并删除。` : ''"
      confirm-text="移除"
      @cancel="pendingRemove = null"
      @confirm="confirmRemove"
    />
  </main>
</template>

<style scoped>
.hint {
  margin: var(--s-2) 0 var(--s-4);
  font-size: var(--fs-12);
}
.wrow {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  border-bottom: 1px solid var(--border-subtle);
}
.wrow .row {
  border-bottom: 0;
}
.wrow__remove {
  flex-shrink: 0;
}
.row__code {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  margin-left: var(--s-1);
}
.chip--st {
  min-height: 20px;
  padding: 0 var(--s-2);
  font-size: var(--fs-12);
  margin-left: var(--s-1);
}
</style>
