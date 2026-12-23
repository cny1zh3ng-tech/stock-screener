<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import BottomTabs from './ui/components/BottomTabs.vue'
import ToastHost from './ui/components/ToastHost.vue'
import SkeletonList from './ui/components/SkeletonList.vue'
import NoticeBar from './ui/components/NoticeBar.vue'
import { useMarketStore } from './stores/market'
import { useWatchStore } from './stores/watch'
import { usePortfolioStore } from './stores/portfolio'
import { useTemplateStore } from './stores/templates'
import { updateReady, applyUpdate } from './update'
import { TAB_PATHS } from './router'

const route = useRoute()
const market = useMarketStore()
const showTabs = computed(() => TAB_PATHS.includes(route.path))

/** 首次打开且没有任何缓存时显示全屏骨架 + 进度说明 */
const firstSyncing = computed(() => market.status === 'loading' && !market.snapshot)
const firstSyncFailed = computed(() => market.status === 'error')

onMounted(() => {
  void market.init()
  void useWatchStore().load()
  void usePortfolioStore().load()
  void useTemplateStore().load()
})

async function retry() {
  await market.retryFromBoot()
}
</script>

<template>
  <RouterView v-slot="{ Component }">
    <KeepAlive include="ResultsPage">
      <component :is="Component" />
    </KeepAlive>
  </RouterView>
  <BottomTabs v-if="showTabs" />
  <ToastHost />
  <button v-if="updateReady && !['trade-new','trade-edit','alert','templates'].includes(String(route.name))" type="button" class="apply" @click="applyUpdate">新版已就绪，点此更新</button>

  <div v-if="(firstSyncing || firstSyncFailed) && route.path !== '/screen'" class="boot" role="alert">
    <div class="boot__inner">
      <h1 class="boot__title">Hitting 好球区</h1>
      <template v-if="firstSyncFailed">
        <NoticeBar kind="error" :text="market.error || '无法连接数据源'" :action-text="market.errorActionText" @action="retry" />
        <p class="boot__hint">{{ market.errorHint }}</p>
      </template>
      <template v-else>
        <p class="boot__status" aria-live="polite">
          {{ market.progress?.label ?? '正在读取本地缓存…' }}
          <span v-if="market.progress && market.progress.total > 1" class="num">
            {{ market.progress.done }}/{{ market.progress.total }}
          </span>
        </p>
        <SkeletonList :rows="8" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.apply{position:fixed;z-index:55;top:var(--safe-top);left:50%;transform:translateX(-50%);white-space:nowrap;padding:12px 18px;border-radius:16px;background:var(--accent);color:var(--text-on-color)}
.boot {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: var(--bg-base);
  padding: calc(var(--safe-top) + var(--s-7)) var(--page-x) var(--s-5);
  overflow-y: auto;
}
.boot__inner {
  max-width: 640px;
  margin: 0 auto;
}
.boot__title {
  font-size: var(--fs-38);
  margin: 0 0 var(--s-5);
  font-weight: 700;
}
.boot__status {
  font-size: var(--fs-15);
  color: var(--text-secondary);
  margin: 0 0 var(--s-4);
}
.boot__hint {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
</style>
