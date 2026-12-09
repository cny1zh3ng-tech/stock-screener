<script setup lang="ts" generic="T">
import { computed, onActivated, onMounted, ref } from 'vue'

/**
 * 虚拟滚动列表：只渲染可视区域附近的行（固定行高）
 */
const props = withDefaults(defineProps<{ items: T[]; rowHeight?: number; overscan?: number; ariaLabel?: string }>(), {
  rowHeight: 64,
  overscan: 6,
  ariaLabel: '结果列表',
})
const emit = defineEmits<{ (e: 'select', item: T, index: number): void }>()

const container = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const viewport = ref(600)

function onScroll() {
  scrollTop.value = container.value?.scrollTop ?? 0
  viewport.value = container.value?.clientHeight ?? 600
}

/** 从详情页返回（组件被 KeepAlive 缓存后重新挂回 DOM）时，浏览器会把容器的 scrollTop 重置为 0，需要按记录的位置恢复 */
function restoreScroll() {
  if (container.value && container.value.scrollTop !== scrollTop.value) container.value.scrollTop = scrollTop.value
  viewport.value = container.value?.clientHeight ?? viewport.value
}
onMounted(restoreScroll)
onActivated(restoreScroll)

const start = computed(() => Math.max(0, Math.floor(scrollTop.value / props.rowHeight) - props.overscan))
const end = computed(() => Math.min(props.items.length, Math.ceil((scrollTop.value + viewport.value) / props.rowHeight) + props.overscan))
const visible = computed(() => props.items.slice(start.value, end.value).map((item, i) => ({ item, index: start.value + i })))
const totalHeight = computed(() => props.items.length * props.rowHeight)
</script>

<template>
  <div ref="container" class="vlist" role="list" :aria-label="ariaLabel" @scroll.passive="onScroll">
    <div class="vlist__spacer" :style="{ height: `${totalHeight}px`, position: 'relative' }">
      <!-- 同时写入 CSS 变量：系统“减弱动态效果”会把 transform 归零，但列表定位不是动效，需保持 -->
      <div class="vlist__window" :style="{ '--vlist-offset': `${start * rowHeight}px`, transform: `translateY(${start * rowHeight}px)` }">
        <div v-for="row in visible" :key="row.index" class="vlist__row" role="listitem" :style="{ height: `${rowHeight}px` }">
          <slot :item="row.item" :index="row.index" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vlist {
  height: 100%;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
.vlist__window {
  will-change: transform;
}
</style>
