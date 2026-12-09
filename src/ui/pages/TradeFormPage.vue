<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import NoticeBar from '../components/NoticeBar.vue'
import StockSearch from '../components/StockSearch.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import { useMarketStore } from '../../stores/market'
import { usePortfolioStore } from '../../stores/portfolio'
import { useToast } from '../../composables/useToast'
import { formatMoney, formatPrice, parseDecimalToInt, todayString } from '../../core/money'
import { TradeValidationError } from '../../core/portfolio'

const props = defineProps<{ id?: string }>()
const route = useRoute()
const router = useRouter()
const market = useMarketStore()
const portfolio = usePortfolioStore()
const toast = useToast()

const editing = computed(() => !!props.id)
const original = computed(() => (props.id ? portfolio.trades.find((t) => t.tradeId === props.id) : undefined))
/** 编辑一条不存在的记录（链接失效或记录已删除）：显示错误并禁止保存 */
const notFound = computed(() => !!props.id && portfolio.loaded && !original.value)

const code = ref<string>('')
const name = computed(() => (code.value ? market.stockOf(code.value)?.name ?? code.value : ''))
const side = ref<'1' | '2'>('1')
const priceText = ref('')
const qtyText = ref('')
const date = ref(todayString())
const commissionText = ref('')
const stampTaxText = ref('')
const transferText = ref('')
const note = ref('')
const feesOpen = ref(false)
const errors = ref<Record<string, string>>({})
const submitting = ref(false)

onMounted(() => {
  const o = original.value
  if (o) {
    code.value = o.code
    side.value = o.side === 1 ? '1' : '2'
    priceText.value = formatPrice(o.price).replaceAll(',', '')
    qtyText.value = String(o.qty)
    date.value = o.tradeDate
    commissionText.value = o.commission ? formatMoney(o.commission).replaceAll(',', '') : ''
    stampTaxText.value = o.stampTax ? formatMoney(o.stampTax).replaceAll(',', '') : ''
    transferText.value = o.transferFee ? formatMoney(o.transferFee).replaceAll(',', '') : ''
    note.value = o.note
    feesOpen.value = !!(o.commission || o.stampTax || o.transferFee)
  } else if (typeof route.query.code === 'string') {
    code.value = route.query.code
  }
  if (typeof route.query.side === 'string' && ['1', '2'].includes(route.query.side)) side.value = route.query.side as '1' | '2'
})

const priceCents = computed(() => parseDecimalToInt(priceText.value, 10000).value)
const qty = computed(() => Number(qtyText.value))
const commission = computed(() => parseDecimalToInt(commissionText.value, 100).value ?? 0)
const stampTax = computed(() => parseDecimalToInt(stampTaxText.value, 100).value ?? 0)
const transferFee = computed(() => parseDecimalToInt(transferText.value, 100).value ?? 0)
const amount = computed(() => (priceCents.value && Number.isFinite(qty.value) ? Math.round((priceCents.value * qty.value) / 100) : null))
const feesTotal = computed(() => commission.value + (side.value === '2' ? stampTax.value : 0) + transferFee.value)

const sellable = computed(() => {
  if (!code.value) return 0
  const before = portfolio.trades.filter((t) => t.code === code.value && !t.deletedAt && t.tradeId !== props.id && t.tradeDate <= date.value)
  return portfolio.positionOf(code.value) ? buildQtyAt(before) : 0
})

function buildQtyAt(trades: typeof portfolio.trades) {
  let qty = 0
  for (const t of [...trades].sort((a, b) => (a.tradeDate !== b.tradeDate ? (a.tradeDate < b.tradeDate ? -1 : 1) : a.createdAt - b.createdAt))) {
    qty += t.side === 1 ? t.qty : -t.qty
  }
  return Math.max(0, qty)
}

function parseField(field: 'price' | 'qty' | 'commission' | 'stampTax' | 'transferFee' | 'date') {
  errors.value = { ...errors.value, [field]: '' }
  if (field === 'price') {
    const r = parseDecimalToInt(priceText.value, 10000)
    if (r.error) errors.value.price = r.error
    else if (r.value === null) errors.value.price = '请输入成交价'
    else if (r.value <= 0) errors.value.price = '成交价必须大于 0'
  }
  if (field === 'qty') {
    if (!/^\d+$/.test(qtyText.value.trim())) errors.value.qty = '数量必须是大于 0 的整数'
    else if (Number(qtyText.value) <= 0) errors.value.qty = '数量必须大于 0'
    else if (Number(qtyText.value) % 100 !== 0) errors.value.qty = 'A 股数量须为 100 股的整数倍'
    else if (side.value === '2' && Number(qtyText.value) > sellable.value) {
      errors.value.qty = sellable.value <= 0 ? '当前没有可卖出的持仓' : `卖出数量超过可卖 ${sellable.value.toLocaleString('en-US')} 股`
    }
  }
  if (field === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value.trim())) errors.value.date = '请选择成交日期'
    else if (date.value > todayString()) errors.value.date = '成交日期不能晚于今天'
  }
  if (field === 'commission' || field === 'transferFee' || field === 'stampTax') {
    const text = field === 'commission' ? commissionText.value : field === 'stampTax' ? stampTaxText.value : transferText.value
    const r = parseDecimalToInt(text, 100)
    if (r.error) errors.value[field] = r.error
  }
}

/** 方向、日期或股票变化后，可卖数量会变：已填写的数量需要重新校验，避免留下过期的错误提示 */
watch([side, date, code], () => {
  if (qtyText.value.trim() !== '') parseField('qty')
})

const canSubmit = computed(() => !!code.value && !!priceText.value && !!qtyText.value && !!date.value && !submitting.value && !notFound.value)

async function submit() {
  errors.value = {}
  if (notFound.value) {
    errors.value = { form: '这条成交记录不存在（可能已被删除），无法保存修改。请返回后重新添加。' }
    return
  }
  parseField('price')
  parseField('qty')
  parseField('date')
  parseField('commission')
  if (side.value === '2') parseField('stampTax')
  parseField('transferFee')
  if (Object.values(errors.value).some(Boolean)) return
  submitting.value = true
  try {
    await portfolio.saveTrade({
      tradeId: props.id,
      code: code.value,
      side: Number(side.value) as 1 | 2,
      price: priceCents.value as number,
      qty: qty.value,
      tradeDate: date.value,
      commission: commission.value,
      stampTax: side.value === '2' ? stampTax.value : 0,
      transferFee: transferFee.value,
      note: note.value,
    })
    toast.success(editing.value ? '已保存修改' : '已添加持仓')
    await market.refreshFast()
    router.replace(`/portfolio/${code.value}`)
  } catch (err) {
    if (err instanceof TradeValidationError) {
      errors.value = { [err.field]: err.message }
    } else {
      errors.value = { form: '保存失败，请重试' }
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="page trade">
    <PageHeader :title="editing ? '编辑成交' : '添加持仓'" />

    <NoticeBar v-if="errors.form || notFound" kind="error" :text="notFound ? '这条成交记录不存在（可能已被删除），无法保存修改。请返回持仓页重新添加。' : errors.form" action-text="返回持仓" @action="router.replace('/portfolio')" />

    <div class="field">
      <label class="field__label" for="trade-stock">股票</label>
      <template v-if="editing || code">
        <div class="picked">
          <span class="picked__name">{{ name }} <span class="num picked__code">{{ code }}</span></span>
          <button v-if="!editing" type="button" class="link" @click="code = ''">重新选择</button>
        </div>
      </template>
      <StockSearch v-else placeholder="输入代码或名称，点击结果选择" auto-focus @select="(c) => (code = c)" />
      <p v-if="!code" class="field__hint">需要先完成一次全市场行情同步，才能按名称搜索。</p>
    </div>

    <div class="field">
      <span class="field__label">方向</span>
      <SegmentedControl
        :options="[
          { value: '1', label: '买入' },
          { value: '2', label: '卖出' },
        ]"
        :model-value="side"
        aria-label="买入或卖出"
        @update:model-value="side = $event as '1' | '2'"
      />
    </div>

    <div class="field-pair">
      <div class="field">
        <label class="field__label" for="trade-price">成交价（元）</label>
        <input id="trade-price" v-model="priceText" class="input" :class="{ 'input--error': errors.price }" type="text" inputmode="decimal" placeholder="例如 10.50" aria-describedby="err-price" @blur="parseField('price')" />
        <p v-if="errors.price" id="err-price" class="field__error" role="alert">{{ errors.price }}</p>
      </div>
      <div class="field">
        <label class="field__label" for="trade-qty">数量（股）</label>
        <input id="trade-qty" v-model="qtyText" class="input" :class="{ 'input--error': errors.qty }" type="text" inputmode="numeric" placeholder="100 的整数倍" aria-describedby="err-qty" @blur="parseField('qty')" />
        <p v-if="errors.qty" id="err-qty" class="field__error" role="alert">{{ errors.qty }}</p>
        <p v-else-if="side === '2'" class="field__hint num">截至该日期可卖 {{ sellable }} 股</p>
      </div>
    </div>

    <div class="field">
      <label class="field__label" for="trade-date">成交日期</label>
      <input id="trade-date" v-model="date" class="input" :class="{ 'input--error': errors.date }" type="date" :max="todayString()" aria-describedby="err-date" @blur="parseField('date')" />
      <p v-if="errors.date" id="err-date" class="field__error" role="alert">{{ errors.date }}</p>
    </div>

    <button type="button" class="fees-toggle" :aria-expanded="feesOpen" @click="feesOpen = !feesOpen">
      手续费（选填，留空按 0 计算）<span class="num fees-toggle__sum" v-if="feesTotal">{{ formatMoney(feesTotal) }} 元</span>
      <span class="fees-toggle__chevron" aria-hidden="true">{{ feesOpen ? '︿' : '﹀' }}</span>
    </button>
    <div v-if="feesOpen" class="fees">
      <div class="field-pair">
        <div class="field">
          <label class="field__label" for="fee-commission">佣金（元）</label>
          <input id="fee-commission" v-model="commissionText" class="input" type="text" inputmode="decimal" placeholder="留空按 0" @blur="parseField('commission')" />
          <p v-if="errors.commission" class="field__error" role="alert">{{ errors.commission }}</p>
        </div>
        <div class="field">
          <label class="field__label" for="fee-transfer">过户费（元）</label>
          <input id="fee-transfer" v-model="transferText" class="input" type="text" inputmode="decimal" placeholder="留空按 0" @blur="parseField('transferFee')" />
          <p v-if="errors.transferFee" class="field__error" role="alert">{{ errors.transferFee }}</p>
        </div>
      </div>
      <div v-if="side === '2'" class="field">
        <label class="field__label" for="fee-stamp">印花税（元，仅卖出）</label>
        <input id="fee-stamp" v-model="stampTaxText" class="input" type="text" inputmode="decimal" placeholder="留空按 0" @blur="parseField('stampTax')" />
        <p v-if="errors.stampTax" class="field__error" role="alert">{{ errors.stampTax }}</p>
      </div>
      <p class="field__hint">默认费率留空，按 0 计算；买入时佣金和过户费计入持仓成本，卖出时各项费用从卖出收入中扣除。</p>
    </div>

    <div class="preview" aria-live="polite">
      <span class="preview__label">成交金额</span>
      <span class="num preview__value">{{ formatMoney(amount) }}</span>
      <span class="preview__label">手续费合计</span>
      <span class="num preview__value">{{ formatMoney(feesTotal) }}</span>
      <template v-if="amount !== null">
        <span class="preview__label">{{ side === '1' ? '实际支出' : '实际收入' }}</span>
        <span class="num preview__value preview__value--strong">{{ formatMoney(side === '1' ? amount + feesTotal : amount - feesTotal) }}</span>
      </template>
    </div>

    <div class="bottom-bar">
      <p v-if="!code" class="bottom-reason">请先选择股票，再保存持仓</p>
      <button type="button" class="btn btn--primary btn--block" :disabled="!canSubmit" :aria-disabled="!canSubmit" @click="submit">
        {{ submitting ? '保存中…' : editing ? '保存修改' : '保存持仓' }}
      </button>
    </div>
  </main>
</template>

<style scoped>
.trade {
  padding-bottom: calc(120px + var(--safe-bottom));
}
.trade :deep(.bottom-bar) {
  flex-wrap: wrap;
}
.bottom-reason {
  flex-basis: 100%;
  order: -1;
  margin: 0;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  text-align: center;
}
.picked {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: var(--tap-min);
  padding: 0 var(--s-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-button);
  background: var(--bg-surface);
}
.picked__name {
  font-weight: 600;
}
.picked__code {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  margin-left: var(--s-1);
}
.link {
  color: var(--accent);
  font-size: var(--fs-12);
}
.field-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--s-3);
}
.fees-toggle {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: var(--tap-min);
  gap: var(--s-2);
  text-align: left;
  font-size: var(--fs-15);
  font-weight: 500;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
}
.fees-toggle__sum {
  margin-left: auto;
  font-size: var(--fs-12);
  color: var(--text-secondary);
}
.fees-toggle__chevron {
  color: var(--text-tertiary);
}
.fees {
  padding-top: var(--s-3);
}
.preview {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--s-1) var(--s-3);
  padding: var(--s-3) 0;
  font-size: var(--fs-15);
}
.preview__label {
  color: var(--text-secondary);
  font-size: var(--fs-12);
}
.preview__value {
  text-align: right;
}
.preview__value--strong {
  font-weight: 600;
}
</style>
