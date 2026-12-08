import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const globalCss = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8')
const badgeSource = readFileSync(new URL('../src/components/ui/badge.tsx', import.meta.url), 'utf8')
const marketplaceSource = readFileSync(new URL('../src/app/marketplace/page.tsx', import.meta.url), 'utf8')
const marketPriceSource = readFileSync(new URL('../src/components/marketplace/market-price-intelligence.tsx', import.meta.url), 'utf8')

function readThemeBlock(selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = globalCss.match(new RegExp(`${escapedSelector}\\s*\\{([\\s\\S]*?)\\n\\}`))
  assert.ok(match, `Expected ${selector} theme block`)
  return match[1]
}

function readColor(block, token) {
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = block.match(new RegExp(`--${escapedToken}:\\s*(#[\\da-fA-F]{6});`))
  assert.ok(match, `Expected color token --${token}`)
  return match[1]
}

function luminance(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map(channel => parseInt(channel, 16) / 255)
  const [red, green, blue] = channels.map(channel => channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4)
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue)
}

function contrastRatio(foreground, background) {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

test('semantic secondary and muted text tokens meet AA on light and dark surfaces', () => {
  const themes = [
    {
      block: readThemeBlock(':root'),
      tokens: ['neutral-400', 'neutral-500', 'muted-foreground', 'secondary-foreground'],
      surfaces: ['#ffffff', '#fafafa', '#f7f4ec', '#f3f0e6'],
    },
    {
      block: readThemeBlock('.dark'),
      tokens: ['neutral-400', 'neutral-500', 'muted-foreground', 'secondary-foreground'],
      surfaces: ['#080d0a', '#111713', '#1e2a21'],
    },
  ]

  for (const theme of themes) {
    for (const token of theme.tokens) {
      const foreground = readColor(theme.block, token)
      for (const surface of theme.surfaces) {
        assert.ok(
          contrastRatio(foreground, surface) >= 4.5,
          `--${token} must reach 4.5:1 on ${surface}`
        )
      }
    }
  }
})

test('primary button background maintains AA contrast with white button text', () => {
  const themes = [readThemeBlock(':root'), readThemeBlock('.dark')]
  for (const theme of themes) {
    assert.ok(contrastRatio(readColor(theme, 'primary'), '#ffffff') >= 4.5)
  }
})

test('category badges and historical chart controls use readable non-monospace styles', () => {
  assert.match(badgeSource, /sm:\s*'[^']*text-\[11px\][^']*font-semibold/)
  assert.match(marketplaceSource, /variant="primary"[^>]*dark:bg-emerald-950[^>]*dark:text-emerald-200/)
  assert.match(marketPriceSource, /text-secondary-foreground hover:bg-neutral-100 dark:hover:bg-card-hover/)
  assert.match(marketPriceSource, /chartAxisStyle = \{ fill: 'var\(--muted-foreground\)'/)
  assert.match(marketPriceSource, /chartLegendStyle = \{ color: 'var\(--foreground\)'/)
  assert.match(globalCss, /'Noto Sans Devanagari', 'Nirmala UI', Mangal/)
})
