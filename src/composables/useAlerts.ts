import { computed } from 'vue'
import { useWatchStore } from '../stores/watch'
import { usePortfolioStore } from '../stores/portfolio'
import { useMarketStore } from '../stores/market'
import { evaluateStock, sortAlerts, type AlertEvent } from '../core/alerts'

/**
 * 止盈止损提示：应用打开 / 回到前台 / 快路径刷新后重算
 * 数据源：规则（自选或持仓股）+ 最新行情 + 持仓盈亏比例
 */
export function useAlerts() {
  const watch = useWatchStore()
  const portfolio = usePortfolioStore()
  const market = useMarketStore()

  const events = computed<AlertEvent[]>(() => {
    const pnlByCode = new Map(portfolio.rows.map((r) => [r.code, r.valuation.qty > 0 ? r.valuation.unrealizedPct : null]))
    const list: AlertEvent[] = []
    for (const rule of watch.rules) {
      const q = market.quoteOf(rule.code)
      const ev = evaluateStock(rule.code, [rule], q?.price ?? null, pnlByCode.get(rule.code) ?? null)
      if (ev) list.push(ev)
    }
    return sortAlerts(list)
  })

  return { events }
}
