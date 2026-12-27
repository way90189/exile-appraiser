import { describe, expect, it } from 'vitest'
import {
  computeRateLimitWaitMs,
  isValidHotBasesData,
  runHotBasesUpdate,
  type HotBasesHttpFn
} from '../src/hot-bases-updater'

describe('hot-bases-updater', () => {
  it('computeRateLimitWaitMs 依 x-rate-limit-ip 完整等待時間窗，避免觸發 429', () => {
    expect(computeRateLimitWaitMs([])).toBe(2200)
    expect(
      computeRateLimitWaitMs([
        ['x-rate-limit-ip', '5:10:60,15:60:300'],
        ['x-rate-limit-ip-state', '4:10:0,5:60:0']
      ])
    ).toBe(12_000)
    expect(
      computeRateLimitWaitMs([
        ['x-rate-limit-ip', '5:10:60,15:60:300'],
        ['x-rate-limit-ip-state', '2:10:0,14:60:0']
      ])
    ).toBe(62_000)
  })

  it('runHotBasesUpdate 查詢國際服 pathofexile.com 帶 securable + collapse=true 並正確篩選 anyIlvl 與 highIlvl', async () => {
    const searchBodies: Array<{ url: string, body: any }> = []
    const http: HotBasesHttpFn = async (url, init) => {
      if (url.includes('poe.ninja/poe2/api/economy/exchange/current/overview')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: [],
          body: JSON.stringify({
            core: { primary: 'divine', rates: { exalted: 375, chaos: 25 } },
            lines: [
              { id: 'exalted', primaryValue: 1 / 375 },
              { id: 'chaos', primaryValue: 1 / 25 },
              { id: 'divine', primaryValue: 1 }
            ]
          })
        }
      }
      if (url.includes('poe.ninja/poe2/api/economy/stash/current/item/overview')) {
        if (url.includes('type=UniqueArmours')) {
          return {
            status: 200,
            statusText: 'OK',
            headers: [],
            body: JSON.stringify({
              core: { primary: 'divine', rates: {} },
              lines: [
                { name: 'Temporalis', baseType: 'Silk Robe', primaryValue: 2600 },
                { name: 'Cheap Boss Unique', baseType: 'Cheap Base', primaryValue: 150 }
              ]
            })
          }
        }
        return { status: 200, statusText: 'OK', headers: [], body: JSON.stringify({ core: { primary: 'divine', rates: {} }, lines: [] }) }
      }
      if (url.includes('www.pathofexile.com/api/trade2/search/poe2/Conquerors%20of%20Wraeclast')) {
        const body = JSON.parse(init?.body ?? '{}')
        searchBodies.push({ url, body })
        if (body.query?.type === 'Silk Robe') {
          return { status: 200, statusText: 'OK', headers: [], body: JSON.stringify({ id: 'q-silk', total: 62, result: ['s1', 's2', 's3'] }) }
        }
        if (body.query?.type === 'Cheap Base') {
          return { status: 200, statusText: 'OK', headers: [], body: JSON.stringify({ id: 'q-cheap', total: 10, result: ['c1', 'c2', 'c3'] }) }
        }
        if (body.query?.filters?.type_filters?.filters?.category?.option === 'accessory.ring') {
          return { status: 200, statusText: 'OK', headers: [], body: JSON.stringify({ id: 'q-ring', total: 500, result: ['r1', 'r2', 'r3'] }) }
        }
        return { status: 200, statusText: 'OK', headers: [], body: JSON.stringify({ id: 'q-empty', total: 0, result: [] }) }
      }
      if (url.includes('/api/trade2/fetch/s1,s2,s3')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: [],
          body: JSON.stringify({
            result: [
              { item: { baseType: 'Silk Robe' }, listing: { price: { amount: 10, currency: 'chaos' } } },
              { item: { baseType: 'Silk Robe' }, listing: { price: { amount: 1, currency: 'divine' } } },
              { item: { baseType: 'Silk Robe' }, listing: { price: { amount: 1, currency: 'divine' } } }
            ]
          })
        }
      }
      if (url.includes('/api/trade2/fetch/c1,c2,c3')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: [],
          body: JSON.stringify({
            result: [
              { item: { baseType: 'Cheap Base' }, listing: { price: { amount: 1, currency: 'exalted' } } },
              { item: { baseType: 'Cheap Base' }, listing: { price: { amount: 1, currency: 'exalted' } } },
              { item: { baseType: 'Cheap Base' }, listing: { price: { amount: 1, currency: 'exalted' } } }
            ]
          })
        }
      }
      if (url.includes('/api/trade2/fetch/r1,r2,r3')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: [],
          body: JSON.stringify({
            result: [
              { item: { baseType: 'Breach Ring' }, listing: { price: { amount: 5, currency: 'exalted' } } },
              { item: { baseType: 'Breach Ring' }, listing: { price: { amount: 6, currency: 'exalted' } } },
              { item: { baseType: 'One Off Ring' }, listing: { price: { amount: 2, currency: 'exalted' } } }
            ]
          })
        }
      }
      throw new Error(`unexpected url: ${url}`)
    }

    const ctrl = new AbortController()
    const data = await runHotBasesUpdate({
      league: 'Conquerors of Wraeclast',
      http,
      signal: ctrl.signal,
      sleep: async () => {},
      now: () => new Date('2026-12-27T04:00:00.000Z')
    })

    expect(isValidHotBasesData(data)).toBe(true)
    expect(data.league).toBe('Conquerors of Wraeclast')
    expect(data.exaltedPerDivine).toBe(375)
    // 所有 trade2 search 皆必須帶 securable + collapse=true
    expect(searchBodies.length).toBeGreaterThan(2)
    for (const s of searchBodies) {
      expect(s.body.query.status).toEqual({ option: 'securable' })
      expect(s.body.query.filters.trade_filters.filters.collapse).toEqual({ option: 'true' })
    }
    // Silk Robe 3rd cheapest = 1 divine = 375 ex (>1 ex) -> 入列；Cheap Base = 1 ex -> 排除
    expect(data.anyIlvl).toEqual(['Silk Robe'])
    expect(data.details?.anyIlvl?.['Silk Robe']?.sampleEx).toBe(375)
    // Breach Ring 有 2 筆 >1 ex -> 入列；One Off Ring 僅 1 筆且 <10 ex -> 排除
    expect(data.highIlvl).toEqual(['Breach Ring'])
  })

  it('支援透過 AbortSignal 立即取消更新', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    await expect(
      runHotBasesUpdate({
        league: 'Conquerors of Wraeclast',
        http: async () => ({ status: 200, statusText: 'OK', headers: [], body: '{}' }),
        signal: ctrl.signal,
        sleep: async () => {}
      })
    ).rejects.toThrow(/Aborted/)
  })
})
