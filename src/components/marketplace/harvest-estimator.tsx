'use client'

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ZodError } from 'zod'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card } from '@/components/ui'
import { useLanguage } from '@/contexts/LanguageContext'
import { calculateHarvestEstimate } from '@/lib/market-insights/harvest'
import {
  getMarketplaceCropReferences,
  HARVEST_AREA_QUICK_OPTIONS,
  HARVEST_CROPS,
  HARVEST_DURATION_QUICK_OPTIONS,
  parseHarvestPreferences,
  type HarvestFormState,
  type HarvestPriceSource,
} from '@/lib/market-insights/harvest-preferences'

const savedInputsKey = 'agribridge.harvest-estimator.inputs.v1'
const rememberInputsKey = 'agribridge.harvest-estimator.remember-inputs'

const initialForm: HarvestFormState = {
  crop: '',
  variety: '',
  area: '',
  areaUnit: 'acre',
  sowingDate: '',
  harvestMethod: 'duration',
  expectedDurationDays: '',
  expectedHarvestDate: '',
  yieldAmount: '',
  yieldUnit: 'kg/acre',
  cropLossPercent: '0',
  sellingPricePerKg: '',
}

type MarketplaceCatalog = {
  crop: string
  status: 'loading' | 'ready' | 'error'
  varieties: string[]
  referencePricePerKg: number | null
  priceListingCount: number
}

function optionalNumber(value: string) {
  return value.trim() === '' ? undefined : Number(value)
}

function localDateValue() {
  const today = new Date()
  const year = today.getFullYear()
  const month = String(today.getMonth() + 1).padStart(2, '0')
  const day = String(today.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function displayDate(value: string, language: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  const locale = language === 'hi' ? 'hi-IN' : language === 'mr' ? 'mr-IN' : 'en-IN'
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(date)
}

const tooltipStyle = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--border)',
  borderRadius: '0.5rem',
  color: 'var(--foreground)',
}

export function HarvestEstimator() {
  const { t, language } = useLanguage()
  const [form, setForm] = useState(initialForm)
  const [priceSource, setPriceSource] = useState<HarvestPriceSource>(null)
  const [catalog, setCatalog] = useState<MarketplaceCatalog | null>(null)
  const [customCropSelected, setCustomCropSelected] = useState(false)
  const [durationChoice, setDurationChoice] = useState('')
  const [rememberInputs, setRememberInputs] = useState(false)
  const [storageReady, setStorageReady] = useState(false)
  const [storageNotice, setStorageNotice] = useState('')
  const inventoryCache = useRef<unknown[] | null>(null)

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        const shouldRestore = window.localStorage.getItem(rememberInputsKey) === 'true'
        if (shouldRestore) {
          const saved = window.localStorage.getItem(savedInputsKey)
          let parsed: unknown
          try {
            parsed = saved === null ? null : JSON.parse(saved)
          } catch {
            parsed = null
          }

          const restored = parseHarvestPreferences(parsed)
          if (restored) {
            setRememberInputs(true)
            setForm(restored.form)
            setPriceSource(restored.priceSource)
            if (restored.form.expectedDurationDays) {
              const duration = Number(restored.form.expectedDurationDays)
              setDurationChoice(
                HARVEST_DURATION_QUICK_OPTIONS.some(option => option === duration)
                  ? String(duration)
                  : 'custom'
              )
            }
            setStorageNotice('restored')
          } else {
            window.localStorage.removeItem(savedInputsKey)
            window.localStorage.removeItem(rememberInputsKey)
            setStorageNotice('invalid')
          }
        }
      } catch {
        setStorageNotice('unavailable')
      } finally {
        setStorageReady(true)
      }
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [])

  useEffect(() => {
    if (!storageReady || !rememberInputs) return
    try {
      window.localStorage.setItem(rememberInputsKey, 'true')
      window.localStorage.setItem(savedInputsKey, JSON.stringify({
        version: 1,
        form,
        priceSource,
      }))
    } catch {
      window.setTimeout(() => {
        setStorageNotice(current => current === 'unavailable' ? current : 'unavailable')
      }, 0)
    }
  }, [form, priceSource, rememberInputs, storageReady])

  useEffect(() => {
    const crop = form.crop.trim()
    if (!crop) return

    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      setCatalog({
        crop,
        status: 'loading',
        varieties: [],
        referencePricePerKg: null,
        priceListingCount: 0,
      })

      const applyProducts = (products: unknown) => {
        const references = getMarketplaceCropReferences(products, crop)
        if (!Array.isArray(products)) throw new Error('Marketplace listings returned an invalid response.')
        inventoryCache.current = products
        setCatalog({ crop, status: 'ready', ...references })
      }

      const showCatalogError = () => {
        setCatalog({
          crop,
          status: 'error',
          varieties: [],
          referencePricePerKg: null,
          priceListingCount: 0,
        })
      }

      try {
        if (inventoryCache.current) {
          applyProducts(inventoryCache.current)
          return
        }
        void fetch('/api/inventory', {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: controller.signal,
        }).then(async response => {
          if (!response.ok) throw new Error('Marketplace listings are unavailable.')
          applyProducts(await response.json())
        }).catch(error => {
          if (error instanceof Error && error.name === 'AbortError') return
          showCatalogError()
        })
      } catch {
        showCatalogError()
      }
    }, 250)

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [form.crop])

  const validation = useMemo(() => {
    const hasInput = Boolean(
      form.crop ||
      form.variety ||
      form.area ||
      form.sowingDate ||
      form.expectedDurationDays ||
      form.expectedHarvestDate ||
      form.yieldAmount ||
      form.sellingPricePerKg
    )

    if (!hasInput) return { estimate: null, error: '' }

    try {
      return {
        estimate: calculateHarvestEstimate({
          ...form,
          area: optionalNumber(form.area),

          // Only validate the active harvest timing field.
          expectedDurationDays:
            form.harvestMethod === 'duration'
              ? optionalNumber(form.expectedDurationDays)
              : undefined,

          expectedHarvestDate:
            form.harvestMethod === 'date'
              ? form.expectedHarvestDate || undefined
              : undefined,

          yieldAmount: optionalNumber(form.yieldAmount),
          cropLossPercent: optionalNumber(form.cropLossPercent),
          sellingPricePerKg: optionalNumber(form.sellingPricePerKg),
        }),
        error: '',
      }
    } catch (error) {
      if (error instanceof ZodError) {
        return {
          estimate: null,
          error: t('insights.harvest.validation'),
        }
      }

      throw error
    }
  }, [form, t])

  const update = <K extends keyof HarvestFormState>(
    key: K,
    value: HarvestFormState[K]
  ) => {
    setForm(previous => ({ ...previous, [key]: value }))
  }

  const updateCrop = (value: string) => {
    setCustomCropSelected(false)
    setForm(previous => ({
      ...previous,
      crop: value,
      variety: '',
      sellingPricePerKg: '',
    }))
    setPriceSource(null)
  }

  const selectCustomCrop = () => {
    setCustomCropSelected(true)
    setForm(previous => ({
      ...previous,
      crop: '',
      variety: '',
      sellingPricePerKg: '',
    }))
    setPriceSource(null)
  }

  const updateCustomCrop = (value: string) => {
    setForm(previous => ({
      ...previous,
      crop: value,
      ...(previous.crop !== value ? { sellingPricePerKg: '' } : {}),
    }))
    if (form.crop !== value) setPriceSource(null)
  }

  const handleRememberInputsChange = (checked: boolean) => {
    setRememberInputs(checked)
    if (checked) {
      setStorageNotice('')
      return
    }
    try {
      window.localStorage.removeItem(savedInputsKey)
      window.localStorage.removeItem(rememberInputsKey)
      setStorageNotice('cleared')
    } catch {
      setStorageNotice('unavailable')
    }
  }

  const resetSavedInputs = () => {
    setForm(initialForm)
    setPriceSource(null)
    setCustomCropSelected(false)
    setDurationChoice('')
    setRememberInputs(false)
    try {
      window.localStorage.removeItem(savedInputsKey)
      window.localStorage.removeItem(rememberInputsKey)
      setStorageNotice('cleared')
    } catch {
      setStorageNotice('unavailable')
    }
  }

  const cropOtherLabel = t('insights.harvest.crop_other')
  const durationOptions = HARVEST_DURATION_QUICK_OPTIONS.map(String)
  const selectedDurationChoice = durationChoice ||
    (durationOptions.includes(form.expectedDurationDays)
      ? form.expectedDurationDays
      : form.expectedDurationDays ? 'custom' : '')

  const matchingCatalog = catalog?.crop === form.crop.trim() ? catalog : null
  const estimate = validation.estimate

  const chartData = estimate
    ? [
        {
          name: t('insights.harvest.gross'),
          quantity: estimate.grossHarvestKg,
          fill: 'var(--chart-modal)',
        },
        {
          name: t('insights.harvest.loss'),
          quantity: estimate.estimatedLossKg,
          fill: 'var(--chart-maximum)',
        },
        {
          name: t('insights.harvest.saleable'),
          quantity: estimate.saleableHarvestKg,
          fill: 'var(--chart-minimum)',
        },
      ]
    : []

  return (
    <Card className="space-y-5 border border-border bg-card-bg p-5 shadow-xs sm:p-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest-700 dark:text-[#8FBF2E]">
          {t('insights.harvest.title')}
        </p>

        <h3 className="mt-1 text-xl font-bold text-foreground">
          {t('insights.harvest.subtitle')}
        </h3>

        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
          {t('insights.harvest.disclaimer')}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SearchableCropField
          label={t('insights.harvest.crop')}
          value={customCropSelected ? cropOtherLabel : form.crop}
          otherLabel={cropOtherLabel}
          onChange={value => value === cropOtherLabel ? selectCustomCrop() : updateCrop(value)}
        />

        {customCropSelected && (
          <Field
            label={t('insights.harvest.crop_custom')}
            value={form.crop}
            onChange={updateCustomCrop}
            maxLength={80}
          />
        )}

        <Field
          label={t('insights.harvest.variety')}
          value={form.variety}
          onChange={value => update('variety', value)}
          maxLength={80}
          list="harvest-varieties"
        />

        <NumberField
          label={t('insights.harvest.area')}
          value={form.area}
          onChange={value => update('area', value)}
          min="0.0001"
          step="any"
        />

        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-semibold text-secondary-foreground">
            {t('insights.harvest.area_quick')}
          </p>
          <div className="flex flex-wrap gap-2">
            {HARVEST_AREA_QUICK_OPTIONS.map(option => (
              <button
                key={option}
                type="button"
                aria-pressed={form.area === option}
                aria-label={`${option} ${t(form.areaUnit === 'acre' ? 'insights.harvest.acre' : 'insights.harvest.hectare')}`}
                onClick={() => update('area', option)}
                className={`rounded-custom border px-3 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40 ${
                  form.area === option
                    ? 'border-forest-700 bg-forest-700 text-white'
                    : 'border-border bg-card-bg text-foreground hover:bg-card-hover'
                }`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        <SelectField
          label={t('insights.harvest.area_unit')}
          value={form.areaUnit}
          onChange={value =>
            update('areaUnit', value as HarvestFormState['areaUnit'])
          }
        >
          <option value="acre">
            {t('insights.harvest.acre')}
          </option>
          <option value="hectare">
            {t('insights.harvest.hectare')}
          </option>
        </SelectField>

        <Field
          label={t('insights.harvest.sowing_date')}
          type="date"
          value={form.sowingDate}
          onChange={value => update('sowingDate', value)}
          action={
            <button
              type="button"
              onClick={() => update('sowingDate', localDateValue())}
              className="shrink-0 rounded-custom border border-border bg-card-bg px-3 py-2 text-xs font-semibold text-foreground hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40"
            >
              {t('insights.harvest.today')}
            </button>
          }
        />

        <SelectField
          label={t('insights.harvest.harvest_method')}
          value={form.harvestMethod}
          onChange={value =>
            update(
              'harvestMethod',
              value as HarvestFormState['harvestMethod']
            )
          }
        >
          <option value="duration">
            {t('insights.harvest.duration_option')}
          </option>
          <option value="date">
            {t('insights.harvest.date_option')}
          </option>
        </SelectField>

        {form.harvestMethod === 'duration' ? (
          <>
            <SelectField
              label={t('insights.harvest.duration_quick')}
              value={selectedDurationChoice}
              onChange={value => {
                setDurationChoice(value)
                if (value !== 'custom' && value !== '') {
                  update('expectedDurationDays', value)
                }
              }}
            >
              <option value="">{t('insights.harvest.duration_choose')}</option>
              {HARVEST_DURATION_QUICK_OPTIONS.map(option => (
                <option key={option} value={String(option)}>
                  {option} {t('insights.harvest.days')}
                </option>
              ))}
              <option value="custom">{t('insights.harvest.duration_custom')}</option>
            </SelectField>

            <NumberField
              label={t('insights.harvest.duration')}
              value={form.expectedDurationDays}
              onChange={value => {
                update('expectedDurationDays', value)
                setDurationChoice(
                  durationOptions.includes(value) ? value : value ? 'custom' : ''
                )
              }}
              min="1"
              max="2000"
              step="1"
            />
          </>
        ) : (
          <Field
            label={t('insights.harvest.harvest_date')}
            type="date"
            value={form.expectedHarvestDate}
            onChange={value => update('expectedHarvestDate', value)}
          />
        )}

        <NumberField
          label={t('insights.harvest.yield')}
          value={form.yieldAmount}
          onChange={value => update('yieldAmount', value)}
          min="0.0001"
          step="any"
        />

        <SelectField
          label={t('insights.harvest.yield_unit')}
          value={form.yieldUnit}
          onChange={value =>
            update('yieldUnit', value as HarvestFormState['yieldUnit'])
          }
        >
          <option value="kg/acre">
            {t('insights.harvest.kg_per_acre')}
          </option>
          <option value="kg/hectare">
            {t('insights.harvest.kg_per_hectare')}
          </option>
        </SelectField>

        <NumberField
          label={t('insights.harvest.loss_percent')}
          value={form.cropLossPercent}
          onChange={value => update('cropLossPercent', value || '0')}
          min="0"
          max="100"
          step="0.1"
        />

        <div className="min-w-0 self-end">
          <input
            type="range"
            min="0"
            max="100"
            step="0.1"
            value={form.cropLossPercent || '0'}
            aria-label={t('insights.harvest.loss_percent')}
            onChange={event => update('cropLossPercent', event.target.value)}
            className="w-full accent-forest-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40"
          />
          <output className="block text-right text-xs font-semibold text-foreground">
            {form.cropLossPercent || '0'}%
          </output>
        </div>

        <NumberField
          label={t('insights.harvest.selling_price')}
          value={form.sellingPricePerKg}
          onChange={value => {
            update('sellingPricePerKg', value)
            setPriceSource(value.trim() ? 'manual' : null)
          }}
          min="0.01"
          step="any"
        />
      </div>

      {matchingCatalog && form.crop.trim() && (
        <div
          className="space-y-2 rounded-custom border border-border bg-neutral-50 px-3 py-2.5 text-xs leading-relaxed text-neutral-700 dark:bg-card-hover dark:text-foreground"
          aria-live="polite"
        >
          <datalist id="harvest-varieties">
            {matchingCatalog.varieties.map(variety => (
              <option key={variety} value={variety} />
            ))}
          </datalist>

          {matchingCatalog.status === 'loading' && (
            <p>{t('insights.harvest.catalog_loading')}</p>
          )}
          {matchingCatalog.status === 'error' && (
            <p role="status">{t('insights.harvest.catalog_error')}</p>
          )}
          {matchingCatalog.status === 'ready' && matchingCatalog.varieties.length > 0 && (
            <p>{t('insights.harvest.variety_source')}</p>
          )}
          {matchingCatalog.status === 'ready' && matchingCatalog.referencePricePerKg !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                {t('insights.harvest.price_reference_source')}{' '}
                {matchingCatalog.priceListingCount}{' '}
                {t('insights.harvest.price_reference_count')}. ₹
                {matchingCatalog.referencePricePerKg.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })} / kg.
              </p>
              <button
                type="button"
                onClick={() => {
                  const referencePrice = matchingCatalog.referencePricePerKg
                  if (referencePrice === null) return
                  update('sellingPricePerKg', referencePrice.toFixed(2))
                  setPriceSource('marketplace')
                }}
                className="rounded-custom border border-forest-700 px-3 py-2 font-semibold text-forest-900 hover:bg-forest-700/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40 dark:text-[#8FBF2E]"
              >
                {t('insights.harvest.use_price_reference')}
              </button>
            </div>
          )}
          {matchingCatalog.status === 'ready' && matchingCatalog.priceListingCount === 0 && (
            <p>{t('insights.harvest.no_price_reference')}</p>
          )}
          {priceSource === 'marketplace' && (
            <p>{t('insights.harvest.price_reference_selected')}</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-custom border border-border bg-card-bg px-3 py-3">
        <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <input
            type="checkbox"
            checked={rememberInputs}
            onChange={event => handleRememberInputsChange(event.target.checked)}
            className="h-4 w-4 accent-forest-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40"
          />
          {t('insights.harvest.remember_inputs')}
        </label>
        <button
          type="button"
          onClick={resetSavedInputs}
          className="rounded-custom border border-border px-3 py-2 text-xs font-semibold text-foreground hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest-700/40"
        >
          {t('insights.harvest.reset_saved')}
        </button>
        {storageNotice && (
          <p className="w-full text-xs text-neutral-700 dark:text-foreground" role="status">
            {t(`insights.harvest.remember_${storageNotice}`)}
          </p>
        )}
      </div>

      {validation.error && (
        <p
          role="status"
          className="rounded-custom border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {validation.error}
        </p>
      )}

      {estimate ? (
        <div className="grid gap-4 xl:grid-cols-[1fr_1.2fr]">
          <div className="grid gap-3 sm:grid-cols-2">
            <ResultCard
              label={t('insights.harvest.gross')}
              value={`${estimate.grossHarvestKg.toLocaleString('en-IN')} kg`}
            />

            <ResultCard
              label={t('insights.harvest.loss')}
              value={`${estimate.estimatedLossKg.toLocaleString('en-IN')} kg`}
            />

            <ResultCard
              label={t('insights.harvest.saleable')}
              value={`${estimate.saleableHarvestKg.toLocaleString('en-IN')} kg`}
            />

            <ResultCard
              label={t('insights.harvest.expected_date')}
              value={displayDate(estimate.expectedHarvestDate, language)}
            />

            {estimate.estimatedRevenue !== null && (
              <ResultCard
                label={t('insights.harvest.gross_revenue')}
                value={`₹${estimate.estimatedRevenue.toLocaleString('en-IN')}`}
              />
            )}
          </div>

          <div className="min-w-0 rounded-custom border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">
              {t('insights.harvest.chart_title')}
            </p>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={chartData}
                  margin={{
                    top: 8,
                    right: 12,
                    left: 0,
                    bottom: 4,
                  }}
                >
                  <CartesianGrid
                    stroke="var(--border)"
                    strokeDasharray="3 3"
                  />

                  <XAxis
                    dataKey="name"
                    tick={{
                      fill: 'var(--muted-foreground)',
                      fontSize: 11,
                    }}
                  />

                  <YAxis
                    tick={{
                      fill: 'var(--muted-foreground)',
                      fontSize: 11,
                    }}
                    width={68}
                  />

                  <Tooltip
                    contentStyle={tooltipStyle}
                    itemStyle={{ color: 'var(--foreground)' }}
                    labelStyle={{ color: 'var(--foreground)' }}
                    formatter={value => [
                      `${Number(value).toLocaleString('en-IN')} kg`,
                      t('insights.harvest.quantity'),
                    ]}
                  />

                  <Bar dataKey="quantity" radius={[5, 5, 0, 0]}>
                    {chartData.map(entry => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="xl:col-span-2 rounded-custom border border-border bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-700 dark:bg-card-hover dark:text-foreground">
            <p className="font-semibold text-foreground">
              {t('insights.harvest.assumptions')}
            </p>

            <p className="mt-1">
              {estimate.crop}
              {estimate.variety ? ` · ${estimate.variety}` : ''}:{' '}
              {estimate.areaAcres.toLocaleString('en-IN')}{' '}
              {t('insights.harvest.acres')} /{' '}
              {estimate.areaHectares.toLocaleString('en-IN')}{' '}
              {t('insights.harvest.hectares')}.{' '}
              {t('insights.harvest.user_inputs_only')}
            </p>

            <p className="mt-1">
              {t(form.harvestMethod === 'duration'
                ? 'insights.harvest.duration_result'
                : 'insights.harvest.date_result')}{' '}
              {estimate.expectedDurationDays}{' '}
              {t('insights.harvest.days')}
            </p>

            <p className="mt-1">
              {estimate.estimatedRevenue !== null
                ? priceSource === 'marketplace'
                  ? t('insights.harvest.revenue_marketplace_assumption')
                  : t('insights.harvest.revenue_assumption')
                : t('insights.harvest.no_revenue')}
            </p>
          </div>
        </div>
      ) : (
        <p className="rounded-custom border border-dashed border-border px-4 py-5 text-sm text-neutral-600 dark:text-neutral-400">
          {t('insights.harvest.enter_inputs')}
        </p>
      )}
    </Card>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  maxLength,
  list,
  action,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  maxLength?: number
  list?: string
  action?: ReactNode
}) {
  const inputId = useId()

  return (
    <div className="block min-w-0">
      <label htmlFor={inputId} className="mb-1.5 block text-xs font-semibold text-secondary-foreground">
        {label}
      </label>
      <div className="flex min-w-0 gap-2">
        <input
          id={inputId}
          type={type}
          value={value}
          list={list}
          maxLength={maxLength}
          onChange={event => onChange(event.target.value)}
          className="w-full min-w-0 rounded-custom border border-border bg-card-bg px-3 py-2.5 text-sm text-foreground outline-none focus:border-forest-700 focus:ring-2 focus:ring-forest-700/20"
        />
        {action}
      </div>
    </div>
  )
}

function SearchableCropField({
  label,
  value,
  otherLabel,
  onChange,
}: {
  label: string
  value: string
  otherLabel: string
  onChange: (value: string) => void
}) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-secondary-foreground">
      <span className="mb-1.5 block">{label}</span>
      <input
        type="search"
        list="harvest-crops"
        value={value}
        maxLength={80}
        onChange={event => onChange(event.target.value)}
        className="w-full rounded-custom border border-border bg-card-bg px-3 py-2.5 text-sm text-foreground outline-none focus:border-forest-700 focus:ring-2 focus:ring-forest-700/20"
      />
      <datalist id="harvest-crops">
        {HARVEST_CROPS.map(crop => (
          <option key={crop} value={crop} />
        ))}
        <option value={otherLabel} />
      </datalist>
    </label>
  )
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  min?: string
  max?: string
  step?: string
}) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-secondary-foreground">
      <span className="mb-1.5 block">{label}</span>

      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={event => onChange(event.target.value)}
        className="w-full rounded-custom border border-border bg-card-bg px-3 py-2.5 text-sm text-foreground outline-none focus:border-forest-700 focus:ring-2 focus:ring-forest-700/20"
      />
    </label>
  )
}

function SelectField({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
}) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-secondary-foreground">
      <span className="mb-1.5 block">{label}</span>

      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        className="w-full rounded-custom border border-border bg-card-bg px-3 py-2.5 text-sm text-foreground outline-none focus:border-forest-700 focus:ring-2 focus:ring-forest-700/20"
      >
        {children}
      </select>
    </label>
  )
}

function ResultCard({
  label,
  value,
}: {
  label: string
  value: string
}) {
  return (
    <div className="min-w-0 rounded-custom border border-border bg-neutral-50 p-4 dark:bg-card-hover">
      <p className="text-xs font-semibold text-neutral-500">
        {label}
      </p>

      <p className="mt-2 break-words text-xl font-extrabold text-foreground">
        {value}
      </p>
    </div>
  )
}