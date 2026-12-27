/**
 * PoE 2 熱門基底手動更新器（純 Node/TS，不直接 import electron 以便 vitest 單測）。
 *
 * 僅由使用者手動點擊「手動更新熱門基底」觸發，絕不自動執行：
 * 1. 抓 poe.ninja 國際服通貨匯率（換算成崇高石）
 * 2. 抓 poe.ninja 國際服 >= 100 神聖石傳奇裝備清單
 * 3. 上 pathofexile.com/api/trade2/search/poe2/<league>（即刻購買 securable + 按帳號折疊 collapse=true）
 *    查證上述傳奇底材白底（不限物等）第 3 便宜是否 > 1 崇高石 → anyIlvl（普通裝傳奇底材）
 * 4. 依 21 種裝備分類（不含珠寶）抓普通白底、物等 >= 81、未汙染、即刻購買、collapse=true、標價 > 1 崇高石，
 *    統計近期實際有熱度的基底 → highIlvl（魔法裝高物等熱門基底）
 */
import type { HostFetchInit, HostFetchResult, HotBasesData, HotBasesProgress } from '@ipc/types'

export const HOT_BASES_DEFAULT_LEAGUE = 'Conquerors of Wraeclast'
export const HOT_BASES_MIN_EXALTED = 1
export const HOT_BASES_MIN_ILVL = 81
export const HOT_BASES_MIN_UNIQUE_DIVINE = 100

const UNIQUE_TYPES = [
  'UniqueWeapons',
  'UniqueArmours',
  'UniqueAccessories',
  'UniqueFlasks',
  'UniqueCharms'
] as const

export const HOT_BASES_CATEGORIES = [
  'armour.chest',
  'armour.helmet',
  'armour.gloves',
  'armour.boots',
  'armour.shield',
  'armour.buckler',
  'armour.focus',
  'armour.quiver',
  'accessory.amulet',
  'accessory.ring',
  'accessory.belt',
  'flask',
  'flask.charm',
  'weapon.bow',
  'weapon.crossbow',
  'weapon.wand',
  'weapon.staff',
  'weapon.sceptre',
  'weapon.warstaff',
  'weapon.spear',
  'weapon'
] as const

export type HotBasesHttpFn = (url: string, init?: HostFetchInit) => Promise<HostFetchResult>

export interface RunHotBasesOptions {
  league?: string
  http: HotBasesHttpFn
  signal: AbortSignal
  onProgress?: (p: HotBasesProgress) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => Date
  minExalted?: number
  minHighIlvl?: number
  minUniqueDivine?: number
}

export function isValidHotBasesData (v: unknown): v is HotBasesData {
  if (v == null || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    typeof o.league === 'string' &&
    o.league.length > 0 &&
    typeof o.updatedAt === 'string' &&
    typeof o.minHighIlvl === 'number' &&
    Number.isFinite(o.minHighIlvl) &&
    Array.isArray(o.anyIlvl) &&
    o.anyIlvl.every(s => typeof s === 'string') &&
    Array.isArray(o.highIlvl) &&
    o.highIlvl.every(s => typeof s === 'string')
  )
}

export function normalizeHotBasesLeague (raw: unknown): string {
  if (typeof raw !== 'string') return HOT_BASES_DEFAULT_LEAGUE
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 80 ? trimmed : HOT_BASES_DEFAULT_LEAGUE
}

export function abortableSleep (ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function headerValue (headers: Array<[string, string]>, name: string): string | null {
  const lower = name.toLowerCase()
  for (const [k, v] of headers) {
    if (k.toLowerCase() === lower) return v
  }
  return null
}

/** 依照 GGG x-rate-limit-ip / x-rate-limit-ip-state 計算安全等待時間(ms)，避免觸發 429 600 秒懲罰 */
export function computeRateLimitWaitMs (headers: Array<[string, string]>, baseMs = 2200): number {
  const rules = (headerValue(headers, 'x-rate-limit-ip') ?? '')
    .split(',')
    .map(s => s.split(':').map(Number))
    .filter(a => a.length === 3 && a.every(Number.isFinite))
  const states = (headerValue(headers, 'x-rate-limit-ip-state') ?? '')
    .split(',')
    .map(s => s.split(':').map(Number))
    .filter(a => a.length === 3 && a.every(Number.isFinite))

  let waitMs = baseMs
  for (let i = 0; i < Math.min(rules.length, states.length); i++) {
    const [maxHits, periodSec] = rules[i]
    const [curHits, , penalty] = states[i]
    if (penalty > 0) {
      waitMs = Math.max(waitMs, (penalty + 1) * 1000)
    } else if (curHits >= maxHits - 1) {
      waitMs = Math.max(waitMs, (periodSec + 2) * 1000)
    }
  }
  return waitMs
}

function checkAborted (signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
}

export function isAbortError (e: unknown): boolean {
  return (e instanceof Error && (e.name === 'AbortError' || e.message.includes('request aborted')))
}

export async function runHotBasesUpdate (opts: RunHotBasesOptions): Promise<HotBasesData> {
  const league = normalizeHotBasesLeague(opts.league)
  const encLeague = encodeURIComponent(league)
  const minEx = opts.minExalted ?? HOT_BASES_MIN_EXALTED
  const minIlvl = opts.minHighIlvl ?? HOT_BASES_MIN_ILVL
  const minUniqueDiv = opts.minUniqueDivine ?? HOT_BASES_MIN_UNIQUE_DIVINE
  const sleep = opts.sleep ?? abortableSleep
  const signal = opts.signal
  const report = (p: HotBasesProgress) => { opts.onProgress?.(p) }

  const fetchJson = async (url: string, init?: HostFetchInit): Promise<{ res: HostFetchResult, data: any }> => {
    checkAborted(signal)
    const res = await opts.http(url, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.headers ?? {}) }
    })
    checkAborted(signal)
    let data: any = null
    if (res.status >= 200 && res.status < 300) {
      try { data = JSON.parse(res.body) } catch { data = null }
    }
    return { res, data }
  }

  const waitRateLimit = async (headers: Array<[string, string]>, step: number, done: number, total: number, label: string) => {
    const waitMs = computeRateLimitWaitMs(headers)
    if (waitMs >= 5000) {
      report({
        running: true,
        step,
        totalSteps: 4,
        done,
        total,
        message: `${label}（配合市集限流等待 ${Math.ceil(waitMs / 1000)} 秒…）`
      })
    }
    await sleep(waitMs, signal)
  }

  const tradeSearch = async (queryObj: unknown, sortObj: unknown, step: number, done: number, total: number, label: string): Promise<{ id: string, result: string[], total: number } | null> => {
    const url = `https://www.pathofexile.com/api/trade2/search/poe2/${encLeague}`
    for (let attempt = 0; attempt < 3; attempt++) {
      const { res, data } = await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: queryObj, sort: sortObj })
      })
      if (res.status === 429) {
        const retry = Number(headerValue(res.headers, 'retry-after') ?? '15')
        const sec = Number.isFinite(retry) && retry > 0 ? retry + 1 : 16
        report({ running: true, step, totalSteps: 4, done, total, message: `${label}（市集限流 429，等待 ${sec} 秒後重試…）` })
        await sleep(sec * 1000, signal)
        continue
      }
      await waitRateLimit(res.headers, step, done, total, label)
      if (res.status < 200 || res.status >= 300 || !data) return null
      return data as { id: string, result: string[], total: number }
    }
    return null
  }

  const tradeFetch = async (queryId: string, ids: string[], step: number, done: number, total: number, label: string): Promise<any[]> => {
    if (!ids.length) return []
    const results: any[] = []
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10)
      const url = `https://www.pathofexile.com/api/trade2/fetch/${chunk.join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`
      for (let attempt = 0; attempt < 3; attempt++) {
        const { res, data } = await fetchJson(url)
        if (res.status === 429) {
          const retry = Number(headerValue(res.headers, 'retry-after') ?? '10')
          const sec = Number.isFinite(retry) && retry > 0 ? retry + 1 : 11
          report({ running: true, step, totalSteps: 4, done, total, message: `${label}（讀取限流 429，等待 ${sec} 秒後重試…）` })
          await sleep(sec * 1000, signal)
          continue
        }
        await waitRateLimit(res.headers, step, done, total, label)
        if (res.status >= 200 && res.status < 300 && Array.isArray(data?.result)) {
          results.push(...data.result.filter(Boolean))
        }
        break
      }
    }
    return results
  }

  // [1/4] poe.ninja 通貨匯率
  report({ running: true, step: 1, totalSteps: 4, message: `抓取 ${league} 通貨匯率（poe.ninja）…` })
  const { data: curData } = await fetchJson(
    `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encLeague}&type=Currency`
  )
  if (!curData?.core) {
    throw new Error(`無法取得 ${league} 的 poe.ninja 通貨匯率`)
  }
  const primary: string = curData.core.primary ?? 'divine'
  const exPerPrimary: number = primary === 'exalted' ? 1 : (curData.core.rates?.exalted ?? 0)
  if (!exPerPrimary) {
    throw new Error(`poe.ninja 缺少 ${league} 的崇高石匯率`)
  }
  const exRates = new Map<string, number>([
    ['exalted', 1],
    ['divine', primary === 'divine' ? exPerPrimary : exPerPrimary / (curData.core.rates?.divine ?? 1)],
    ['chaos', primary === 'chaos' ? exPerPrimary : exPerPrimary / (curData.core.rates?.chaos ?? 1)]
  ])
  for (const line of (curData.lines ?? []) as Array<{ id?: string, primaryValue?: number }>) {
    if (line.id && typeof line.primaryValue === 'number') {
      exRates.set(line.id, line.primaryValue * exPerPrimary)
    }
  }
  const priceInExalted = (price: { amount?: number, currency?: string } | undefined): number | null => {
    if (!price || typeof price.amount !== 'number' || !price.currency) return null
    const rate = exRates.get(price.currency)
    if (rate == null) return null
    return price.amount * rate
  }

  // [2/4] poe.ninja >= 100D 傳奇底材
  const bigUniqueBases = new Map<string, { uniqueName: string, div: number }>()
  for (let idx = 0; idx < UNIQUE_TYPES.length; idx++) {
    const type = UNIQUE_TYPES[idx]
    report({
      running: true,
      step: 2,
      totalSteps: 4,
      done: idx,
      total: UNIQUE_TYPES.length,
      message: `抓取高價傳奇清單 (${idx + 1}/${UNIQUE_TYPES.length}: ${type})…`
    })
    if (idx > 0) await sleep(300, signal)
    const { data } = await fetchJson(
      `https://poe.ninja/poe2/api/economy/stash/current/item/overview?league=${encLeague}&type=${type}`
    )
    if (!Array.isArray(data?.lines)) continue
    const p: string = data.core?.primary ?? 'divine'
    const divFactor: number = p === 'divine' ? 1 : (data.core?.rates?.divine ?? 0)
    for (const line of data.lines as Array<{ name?: string, baseType?: string, primaryValue?: number }>) {
      if (typeof line.primaryValue !== 'number' || !line.baseType || !line.name) continue
      const div = p === 'divine' ? line.primaryValue : line.primaryValue * divFactor
      if (div >= minUniqueDiv) {
        const prev = bigUniqueBases.get(line.baseType)
        if (!prev || div > prev.div) {
          bigUniqueBases.set(line.baseType, {
            uniqueName: line.name,
            div: Math.round(div * 10) / 10
          })
        }
      }
    }
  }

  // [3/4] 官方市集查證 >= 100D 傳奇白底（不限物等、即刻購買、collapse=true）
  const anyIlvl: string[] = []
  const anyIlvlDetails: Record<string, { unique: string, uniqueDiv: number, sampleEx: number, total: number }> = {}
  const uniqueEntries = [...bigUniqueBases.entries()]
  for (let idx = 0; idx < uniqueEntries.length; idx++) {
    const [baseType, info] = uniqueEntries[idx]
    const label = `查證傳奇白底 (${idx + 1}/${uniqueEntries.length}: ${baseType})`
    report({ running: true, step: 3, totalSteps: 4, done: idx, total: uniqueEntries.length, message: `${label}…` })
    const s = await tradeSearch(
      {
        status: { option: 'securable' },
        type: baseType,
        stats: [{ type: 'and', filters: [] }],
        filters: {
          type_filters: { filters: { rarity: { option: 'normal' } } },
          misc_filters: { filters: { corrupted: { option: 'false' } } },
          trade_filters: { filters: { collapse: { option: 'true' } } }
        }
      },
      { price: 'asc' },
      3,
      idx,
      uniqueEntries.length,
      label
    )
    if (!s?.result?.length) continue
    const listings = await tradeFetch(s.id, s.result.slice(0, 5), 3, idx, uniqueEntries.length, label)
    const prices = listings
      .map(r => priceInExalted(r?.listing?.price))
      .filter((v): v is number => v != null)
      .sort((a, b) => a - b)
    const sampleEx = prices.length >= 3 ? prices[2] : prices[Math.floor(prices.length / 2)]
    if (s.total >= 3 && sampleEx != null && sampleEx > minEx) {
      anyIlvl.push(baseType)
      anyIlvlDetails[baseType] = {
        unique: info.uniqueName,
        uniqueDiv: info.div,
        sampleEx: Math.round(sampleEx * 100) / 100,
        total: s.total
      }
    }
  }

  // [4/4] 21 個裝備分類取樣 ilvl >= 81、白底、即刻購買、collapse=true、標價 > 1 ex
  const baseStats = new Map<string, { prices: number[], category: string }>()
  for (let idx = 0; idx < HOT_BASES_CATEGORIES.length; idx++) {
    const category = HOT_BASES_CATEGORIES[idx]
    const label = `取樣高物等熱門基底 (${idx + 1}/${HOT_BASES_CATEGORIES.length}: ${category})`
    report({ running: true, step: 4, totalSteps: 4, done: idx, total: HOT_BASES_CATEGORIES.length, message: `${label}…` })
    const s = await tradeSearch(
      {
        status: { option: 'securable' },
        stats: [{ type: 'and', filters: [] }],
        filters: {
          type_filters: {
            filters: {
              category: { option: category },
              rarity: { option: 'normal' },
              ilvl: { min: minIlvl }
            }
          },
          misc_filters: { filters: { corrupted: { option: 'false' } } },
          trade_filters: {
            filters: {
              collapse: { option: 'true' },
              price: { min: minEx + 1 }
            }
          }
        }
      },
      { indexed: 'desc' },
      4,
      idx,
      HOT_BASES_CATEGORIES.length,
      label
    )
    if (!s?.result?.length) continue
    const listings = await tradeFetch(s.id, s.result.slice(0, 10), 4, idx, HOT_BASES_CATEGORIES.length, label)
    for (const r of listings) {
      const baseType: string | undefined = r?.item?.baseType
      const ex = priceInExalted(r?.listing?.price)
      if (!baseType || ex == null || ex <= minEx) continue
      let entry = baseStats.get(baseType)
      if (!entry) {
        entry = { prices: [], category }
        baseStats.set(baseType, entry)
      }
      entry.prices.push(ex)
    }
  }

  const highIlvl: string[] = []
  const highIlvlDetails: Record<string, { category: string, samples: number, medianEx: number }> = {}
  for (const [baseType, info] of baseStats) {
    const sorted = [...info.prices].sort((a, b) => a - b)
    const medianEx = sorted[Math.floor(sorted.length / 2)]
    if (sorted.length >= 2 || medianEx >= 10) {
      highIlvl.push(baseType)
      highIlvlDetails[baseType] = {
        category: info.category,
        samples: sorted.length,
        medianEx: Math.round(medianEx * 100) / 100
      }
    }
  }

  anyIlvl.sort()
  highIlvl.sort()

  const output: HotBasesData = {
    league,
    updatedAt: (opts.now?.() ?? new Date()).toISOString(),
    minExalted: minEx,
    minHighIlvl: minIlvl,
    minUniqueDivine: minUniqueDiv,
    exaltedPerDivine: Math.round((exRates.get('divine') ?? 0) * 10) / 10,
    anyIlvl,
    highIlvl,
    details: {
      anyIlvl: anyIlvlDetails,
      highIlvl: highIlvlDetails
    }
  }

  report({
    running: false,
    step: 4,
    totalSteps: 4,
    done: HOT_BASES_CATEGORIES.length,
    total: HOT_BASES_CATEGORIES.length,
    message: `更新完成：傳奇底材 ${anyIlvl.length} 種、高物等基底 ${highIlvl.length} 種`
  })

  return output
}
