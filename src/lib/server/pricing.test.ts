import { getPricing } from './pricing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listedPrices = {
  'mistral/cached-model': { input_cost_per_token: 4e-7, output_cost_per_token: 2e-6, cache_read_input_token_cost: 4e-8 },
  'mistral/uncached-model': { input_cost_per_token: 4e-7, output_cost_per_token: 2e-6 },
}

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(listedPrices)))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getPricing', () => {
  it('uses the listed cache read price', async () => {
    expect(await getPricing('mistral/cached-model')).toEqual({ input: 4e-7, output: 2e-6, cacheRead: 4e-8, cacheCreation: 0 })
  })

  it('charges cache reads at the input price when no cache price is listed', async () => {
    expect(await getPricing('mistral/uncached-model')).toEqual({ input: 4e-7, output: 2e-6, cacheRead: 4e-7, cacheCreation: 0 })
  })
})
