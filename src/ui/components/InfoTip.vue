<script setup lang="ts">
import { ref } from 'vue'
import Sheet from './Sheet.vue'

/** ⓘ 指标说明：公式 + 数据来源 + 更新频率 */
defineProps<{ title: string; formula: string; source: string; frequency: string; computed?: boolean }>()
const open = ref(false)
</script>

<template>
  <button type="button" class="tip" :aria-label="`查看${title}的口径说明`" @click.stop="open = true">
    <span class="tip__icon" aria-hidden="true">i</span>
    <span v-if="computed" class="tip__tag">按公式计算</span>
  </button>
  <Sheet :open="open" :title="`${title}的口径`" @close="open = false">
    <dl class="tip__dl">
      <dt>计算公式</dt>
      <dd>{{ formula }}</dd>
      <dt>数据来源</dt>
      <dd>{{ source }}</dd>
      <dt>更新频率</dt>
      <dd>{{ frequency }}</dd>
    </dl>
    <p class="tip__note">本应用仅做数据筛选，不构成投资建议。</p>
  </Sheet>
</template>

<style scoped>
.tip {
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
  min-height: var(--tap-min);
  color: var(--text-tertiary);
  vertical-align: middle;
}
.tip__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1px solid currentColor;
  font-size: 10px;
  font-family: var(--font-sans);
  font-style: italic;
  line-height: 1;
}
.tip__tag {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.tip__dl {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--s-2) var(--s-3);
  font-size: var(--fs-15);
}
.tip__dl dt {
  color: var(--text-tertiary);
}
.tip__dl dd {
  margin: 0;
}
.tip__note {
  margin: var(--s-4) 0 0;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
</style>
