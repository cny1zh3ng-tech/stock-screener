<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import NoticeBar from '../components/NoticeBar.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { useMarketStore } from '../../stores/market'
import { useWatchStore } from '../../stores/watch'
import { usePortfolioStore } from '../../stores/portfolio'
import { useSettingsStore } from '../../stores/settings'
import { useToast } from '../../composables/useToast'
import { parseDecimalToInt, formatPrice } from '../../core/money'
import { validateRule } from '../../core/alerts'

const props = defineProps<{ code: string }>()
const router = useRouter()
const market = useMarketStore()
const watch = useWatchStore()
const portfolio = usePortfolioStore()
const settings = useSettingsStore()
const toast = useToast()

const stock = computed(() => market.stockOf(props.code))
const quote = computed(() => market.quoteOf(props.code))
const hasPosition = computed(() => (portfolio.positionOf(props.code)?.qty ?? 0) > 0)
const existing = computed(() => watch.ruleOf(props.code))
const missing = computed(() => !!market.snapshot && !stock.value)
const resyncing = ref(false)

async function resync() {
  resyncing.value = true
  await market.refreshMarket(true)
  resyncing.value = false
}

const kind = ref<'1' | '2'>('1')
const tpLow = ref('')
const tpHigh = ref('')
const slLow = ref('')
const slHigh = ref('')
const nearPct = ref(3)
const errors = ref<Record<string, string>>({})
const confirmDelete = ref(false)

/**
 * 切换模式时清空四个输入：价格（元）与盈亏比例（%）含义不同，沿用旧数字会被当成另一种单位保存。
 * 切回已有规则的模式时从 existing 恢复，方便只改一处。
 */
function restoreFromRule() {
  const r = existing.value
  if (r) {
    kind.value = r.kind === 1 ? '1' : '2'
    nearPct.value = r.nearPct
    const show = (v: number | null) => (v === null ? '' : r.kind === 1 ? formatPrice(v).replaceAll(',', '') : (v / 100).toFixed(2))
    tpLow.value = show(r.tpLow)
    tpHigh.value = show(r.tpHigh)
    slLow.value = show(r.slLow)
    slHigh.value = show(r.slHigh)
  } else {
    kind.value = '1'
    tpLow.value = ''
    tpHigh.value = ''
    slLow.value = ''
    slHigh.value = ''
    nearPct.value = settings.settings.nearPct
  }
  errors.value = {}
}

function switchKind(v: string) {
  if (v === kind.value) return
  kind.value = v as '1' | '2'
  if (existing.value && String(existing.value.kind) === v) {
    restoreFromRule()
    return
  }
  tpLow.value = ''
  tpHigh.value = ''
  slLow.value = ''
  slHigh.value = ''
  errors.value = {}
}

onMounted(() => {
  restoreFromRule()
})

/** 解析输入：价格模式只接受非负数；盈亏比例模式允许负数（止损线通常为负，如 -8） */
function parse(text: string): number | null | 'error' {
  const s = text.trim()
  if (s === '') return null
  const negative = s.startsWith('-')
  const body = negative ? s.slice(1) : s
  if (negative && kind.value === '1') return 'error'
  const r = parseDecimalToInt(body, 10000)
  if (r.error) return 'error'
  if (r.value === null) return 'error'
  if (kind.value === '1') return r.value
  return Math.round(r.value / 100) * (negative ? -1 : 1) // 比例模式：% × 100 的整数
}


function build(): Parameters<typeof validateRule>[0] | null {
  errors.value = {}
  const vals: Record<string, number | null | 'error'> = {
    tpLow: parse(tpLow.value),
    tpHigh: parse(tpHigh.value),
    slLow: parse(slLow.value),
    slHigh: parse(slHigh.value),
  }
  let bad = false
  for (const [k, v] of Object.entries(vals)) {
    if (v === 'error') {
      errors.value[k] = kind.value === '1' ? '请输入正确的价格' : '请输入正确的百分比'
      bad = true
    }
    if (typeof v === 'number' && v <= 0 && k.startsWith('tp')) {
      errors.value[k] = '止盈数值需大于 0'
      bad = true
    }
    if (typeof v === 'number' && k.startsWith('sl') && kind.value === '1' && v <= 0) {
      errors.value[k] = '止损价格需大于 0'
      bad = true
    }
    // 比例模式：止损线必须低于止盈线（如止盈 +15%、止损 -8%）
    if (typeof v === 'number' && k === 'slHigh' && kind.value === '2' && vals.tpLow !== null && vals.tpLow !== 'error' && typeof vals.tpLow === 'number' && v >= vals.tpLow) {
      errors.value[k] = '止损线需低于止盈线'
      bad = true
    }
  }
  if (kind.value === '1' && vals.slLow !== null && vals.slLow !== 'error' && vals.slLow < 0) {
    errors.value.slLow = '止损价格不能为负'
    bad = true
  }
  if (bad) return null
  const rule = {
    kind: Number(kind.value) as 1 | 2,
    tpLow: vals.tpLow as number | null,
    tpHigh: vals.tpHigh as number | null,
    slLow: vals.slLow as number | null,
    slHigh: vals.slHigh as number | null,
    nearPct: nearPct.value,
  }
  const err = validateRule(rule)
  if (err) {
    errors.value[err.field] = err.message
    return null
  }
  return rule
}

/** 返回上一页；直接打开本页（没有上一页）时回到个股详情，避免退出应用 */
function leave() {
  if (window.history.length > 1) router.back()
  else router.replace(`/stock/${props.code}`)
}

async function save() {
  const rule = build()
  if (!rule) return
  await watch.saveRule({ ...rule, code: props.code, ruleId: existing.value?.ruleId, enabled: true })
  toast.success('已设置，将在价格进入区间时提醒')
  void market.refreshFast()
  leave()
}

async function removeRule() {
  if (!existing.value) return
  await watch.deleteRule(existing.value.ruleId)
  confirmDelete.value = false
  toast.info('已删除止盈止损规则')
  leave()
}
</script>

<template>
  <main class="page alert-form">
    <PageHeader :title="`设置止盈止损 ${stock?.name ?? ''}`" />

    <NoticeBar v-if="quote?.suspended" kind="warning" text="该股票当前停牌，恢复交易后才会按最新价判断。" />
    <NoticeBar v-else-if="missing" kind="error" text="行情数据中暂时没有这只股票，规则会保存但不会触发提醒。请确认代码是否正确，或重新同步全市场行情。" :action-text="resyncing ? '同步中…' : '重新同步'" @action="resync" />

    <p class="tertiary quote-line num" v-if="quote?.price != null">
      现价 {{ formatPrice(quote.price) }}<template v-if="hasPosition"> · 持仓盈亏比例可按成本计算</template>
    </p>

    <div class="field">
      <span class="field__label">模式</span>
      <SegmentedControl
        :options="[
          { value: '1', label: '价格区间' },
          { value: '2', label: '盈亏比例' },
        ]"
        :model-value="kind"
        aria-label="止盈止损模式"
        @update:model-value="switchKind"
      />
      <p class="field__hint">
        {{ kind === '1' ? '价格进入止盈区间或止损区间时提醒；价格越过区间另一端仍算进入。' : '按持仓盈亏比例判断：达到止盈线或跌破止损线时提醒。' }}
      </p>
      <p v-if="kind === '2' && !hasPosition" class="field__hint warn">这只股票当前没有持仓，盈亏比例无法计算，规则会保存但不会触发提醒。</p>
    </div>

    <h2 class="group-label">止盈区间</h2>
    <div class="field-pair" :class="{ 'field-pair--single': kind === '2' }">
      <div class="field">
        <label class="field__label" for="tp-low">{{ kind === '1' ? '下限（元）' : '止盈线（%）' }}</label>
        <input id="tp-low" v-model="tpLow" class="input" :class="{ 'input--error': errors.tpLow }" type="text" inputmode="decimal" :placeholder="kind === '1' ? '例如 28' : '例如 15'" aria-describedby="err-tp-low" />
        <p v-if="errors.tpLow" id="err-tp-low" class="field__error" role="alert">{{ errors.tpLow }}</p>
        <p v-else-if="kind === '1'" class="field__hint">价格达到下限即提醒；上限可留空。</p>
      </div>
      <div class="field" v-if="kind === '1'">
        <label class="field__label" for="tp-high">上限（元）</label>
        <input id="tp-high" v-model="tpHigh" class="input" :class="{ 'input--error': errors.tpHigh }" type="text" inputmode="decimal" placeholder="可留空" aria-describedby="err-tp-high" />
        <p v-if="errors.tpHigh" id="err-tp-high" class="field__error" role="alert">{{ errors.tpHigh }}</p>
      </div>
    </div>

    <h2 class="group-label">止损区间</h2>
    <div class="field-pair">
      <div class="field" v-if="kind === '1'">
        <label class="field__label" for="sl-low">下限（元）</label>
        <input id="sl-low" v-model="slLow" class="input" :class="{ 'input--error': errors.slLow }" type="text" inputmode="decimal" placeholder="可留空" aria-describedby="err-sl-low" />
        <p v-if="errors.slLow" id="err-sl-low" class="field__error" role="alert">{{ errors.slLow }}</p>
      </div>
      <div class="field">
        <label class="field__label" for="sl-high">{{ kind === '1' ? '上限（元）' : '止损线（%）' }}</label>
        <input id="sl-high" v-model="slHigh" class="input" :class="{ 'input--error': errors.slHigh }" type="text" inputmode="decimal" :placeholder="kind === '1' ? '例如 21' : '例如 -8'" aria-describedby="err-sl-high" />
        <p v-if="errors.slHigh" id="err-sl-high" class="field__error" role="alert">{{ errors.slHigh }}</p>
        <p v-else-if="kind === '1'" class="field__hint">价格跌破上限即提醒；下限可留空。</p>
      </div>
    </div>
    <p class="field__hint">止损区间需低于止盈区间。{{ kind === '1' ? '单位：元' : '' }}</p>

    <h2 class="group-label">“即将进入”提醒范围</h2>
    <div class="field">
      <SegmentedControl
        :options="[
          { value: '1', label: '1%' },
          { value: '2', label: '2%' },
          { value: '3', label: '3%' },
          { value: '5', label: '5%' },
          { value: '10', label: '10%' },
        ]"
        :model-value="String(nearPct)"
        aria-label="即将进入阈值"
        @update:model-value="nearPct = Number($event)"
      />
      <p class="field__hint">
        {{ kind === '1' ? '距止盈/止损边界 3% 以内时显示“即将进入”。'.replace('3%', `${nearPct}%`) : '距止盈/止损线的盈亏比例差距在设定百分点以内时显示“即将进入”。' }}
      </p>
      <p class="field__hint">全局默认值可在设置页修改。</p>
    </div>

    <div class="bottom-bar">
      <button v-if="existing" type="button" class="btn btn--danger" @click="confirmDelete = true">删除规则</button>
      <button type="button" class="btn btn--primary" @click="save">保存规则</button>
    </div>

    <ConfirmDialog
      :open="confirmDelete"
      title="删除止盈止损规则？"
      :message="`删除后 ${stock?.name ?? ''} 将不再在主页显示止盈止损提醒。`"
      confirm-text="删除规则"
      @cancel="confirmDelete = false"
      @confirm="removeRule"
    />
  </main>
</template>

<style scoped>
.alert-form {
  padding-bottom: calc(80px + var(--safe-bottom));
}
.quote-line {
  margin: 0 0 var(--s-4);
  font-size: var(--fs-15);
  color: var(--text-secondary);
}
.field-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--s-3);
}
/* 盈亏比例模式每行只有一个输入框 */
.field-pair--single {
  grid-template-columns: 1fr;
}
.field-pair .field {
  margin-bottom: var(--s-2);
}
.field__hint.warn {
  color: var(--warning);
}
</style>
