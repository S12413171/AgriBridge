import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  HARVEST_AREA_QUICK_OPTIONS,
  HARVEST_CROPS,
  HARVEST_DURATION_QUICK_OPTIONS,
  getMarketplaceCropReferences,
  parseHarvestPreferences,
} from '../src/lib/market-insights/harvest-preferences.ts'
import { calculateHarvestEstimate } from '../src/lib/market-insights/harvest.ts'

const initialForm = {
  crop: 'Tomato',
  variety: 'Roma',
  area: '2',
  areaUnit: 'hectare',
  sowingDate: '2026-01-01',
  harvestMethod: 'duration',
  expectedDurationDays: '90',
  expectedHarvestDate: '',
  yieldAmount: '1000',
  yieldUnit: 'kg/acre',
  cropLossPercent: '20',
  sellingPricePerKg: '12',
}

test('crop and quick-select options match the requested choices', () => {
  assert.deepEqual(HARVEST_CROPS, [
    'Tomato', 'Onion', 'Potato', 'Brinjal', 'Capsicum', 'Bitter Gourd',
    'Pointed Gourd', 'Carrot', 'Cabbage', 'Cauliflower',
  ])
  assert.deepEqual(HARVEST_AREA_QUICK_OPTIONS, ['0.5', '1', '2', '5', '10'])
  assert.deepEqual(HARVEST_DURATION_QUICK_OPTIONS, [30, 45, 60, 75, 90, 120])
})

test('saved calculator inputs restore only when the version and every value validate', () => {
  const saved = { version: 1, form: initialForm, priceSource: 'marketplace' }
  assert.deepEqual(parseHarvestPreferences(saved), {
    form: initialForm,
    priceSource: 'marketplace',
  })
  assert.equal(parseHarvestPreferences({ ...saved, version: 0 }), null)
  assert.equal(parseHarvestPreferences({
    ...saved,
    form: { ...initialForm, cropLossPercent: '100.1' },
  }), null)
  assert.equal(parseHarvestPreferences({
    ...saved,
    form: { ...initialForm, sowingDate: '2026-02-30' },
  }), null)
  assert.equal(parseHarvestPreferences({
    ...saved,
    form: { ...initialForm, sellingPricePerKg: '' },
  }), null)
})

test('marketplace references use available exact-crop listings and only kg prices', () => {
  const references = getMarketplaceCropReferences([
    { name: 'Tomatoes', variety: 'Roma', is_available: true, quantity: 10, unit: 'kg', price_per_unit: 20 },
    { name: 'tomato', variety: 'Cherry', is_available: true, quantity: 5, unit: 'kg', price_per_unit: 30 },
    { name: 'Tomato', variety: 'Unavailable', is_available: false, quantity: 5, unit: 'kg', price_per_unit: 40 },
    { name: 'Tomato', variety: 'Quintal only', is_available: true, quantity: 5, unit: 'quintal', price_per_unit: 2000 },
    { name: 'Onion', variety: 'Different crop', is_available: true, quantity: 5, unit: 'kg', price_per_unit: 10 },
  ], 'Tomato')
  assert.deepEqual(references, {
    varieties: ['Cherry', 'Quintal only', 'Roma'],
    referencePricePerKg: 25,
    priceListingCount: 2,
  })
  assert.throws(() => getMarketplaceCropReferences({ rows: [] }, 'Tomato'))
})

test('date timing, hectare yield basis, and optional price preserve deterministic calculations', () => {
  const result = calculateHarvestEstimate({
    crop: 'Carrot',
    variety: '',
    area: 1.5,
    areaUnit: 'acre',
    sowingDate: '2026-04-01',
    harvestMethod: 'date',
    expectedHarvestDate: '2026-04-11',
    yieldAmount: 2000,
    yieldUnit: 'kg/hectare',
    cropLossPercent: 10,
  })
  assert.equal(result.expectedDurationDays, 10)
  assert.equal(result.expectedHarvestDate, '2026-04-11')
  assert.equal(result.areaHectares, 0.61)
  assert.equal(result.grossHarvestKg, 1214.06)
  assert.equal(result.estimatedLossKg, 121.41)
  assert.equal(result.saleableHarvestKg, 1092.65)
  assert.equal(result.estimatedRevenue, null)
})

test('harvest UI keeps custom crop, manual pricing, timing modes, remember/reset and accessible contrast controls', async () => {
  const component = await readFile(new URL('../src/components/marketplace/harvest-estimator.tsx', import.meta.url), 'utf8')
  assert.match(component, /list="harvest-crops"/)
  assert.match(component, /crop_other/)
  assert.match(component, /setPriceSource\('marketplace'\)/)
  assert.match(component, /setPriceSource\(value\.trim\(\) \? 'manual' : null\)/)
  assert.match(component, /onChange=\{updateCustomCrop\}/)
  assert.match(component, /update\('sowingDate', localDateValue\(\)\)/)
  assert.match(component, /HARVEST_AREA_QUICK_OPTIONS/)
  assert.match(component, /HARVEST_DURATION_QUICK_OPTIONS/)
  assert.match(component, /type="range"/)
  assert.match(component, /type="date"/)
  assert.match(component, /localStorage/)
  assert.match(component, /reset_saved/)
  assert.match(component, /window\.localStorage\.removeItem\(savedInputsKey\)/)
  assert.match(component, /dark:bg-card-hover dark:text-foreground/)
  assert.match(component, /itemStyle=\{\{ color: 'var\(--foreground\)' \}\}/)
  assert.match(component, /form\.harvestMethod === 'duration'/)
  assert.match(component, /form\.harvestMethod === 'date'/)
})

test('assumption text and chart tooltip colors meet readable contrast in both themes', async () => {
  const styles = await readFile(new URL('../src/app/globals.css', import.meta.url), 'utf8')
  const lightTheme = styles.match(/:root\s*\{([^}]+)\}/)?.[1]
  const darkTheme = styles.match(/\.dark\s*\{([^}]+)\}/)?.[1]
  assert.ok(lightTheme)
  assert.ok(darkTheme)

  const token = (theme, name) => theme.match(new RegExp(`--${name}:\\s*(#[\\da-fA-F]{6})`))?.[1]
  const luminance = color => {
    const channels = color.match(/[\da-fA-F]{2}/g).map(channel => parseInt(channel, 16) / 255)
    const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }
  const contrast = (foreground, background) => {
    const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
    return (values[0] + 0.05) / (values[1] + 0.05)
  }

  assert.ok(contrast(token(lightTheme, 'neutral-700'), token(lightTheme, 'neutral-50')) >= 4.5)
  assert.ok(contrast(token(darkTheme, 'foreground'), token(darkTheme, 'card-hover')) >= 4.5)
  assert.ok(contrast(token(lightTheme, 'muted-foreground'), token(lightTheme, 'card-bg')) >= 4.5)
  assert.ok(contrast(token(darkTheme, 'muted-foreground'), token(darkTheme, 'card-bg')) >= 4.5)
  assert.ok(contrast(token(lightTheme, 'foreground'), token(lightTheme, 'surface-elevated')) >= 4.5)
  assert.ok(contrast(token(darkTheme, 'foreground'), token(darkTheme, 'surface-elevated')) >= 4.5)
})
