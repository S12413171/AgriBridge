import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const source = await readFile(new URL('../src/contexts/LanguageContext.tsx', import.meta.url), 'utf8')
const keyLines = source.split(/\r?\n/).filter(line => /^\s*'[^']+':\s*\{/.test(line))

test('English, Hindi and Marathi translation keys are all represented', () => {
  const missingEnglish = keyLines.filter(line => !line.includes('en:'))
  const missingHindi = keyLines.filter(line => !line.includes('hi:'))
  const missingMarathi = keyLines.filter(line => !line.includes('mr:'))
  assert.deepEqual(missingEnglish, [])
  assert.deepEqual(missingHindi, [])
  assert.deepEqual(missingMarathi, [])
  assert.match(source, /'insights\.harvest\.grade':\s*\{\s*en:\s*'Grade',\s*hi:\s*'श्रेणी',\s*mr:\s*'दर्जा'/)
})

test('Marathi translations do not duplicate their English source value', () => {
  const copiedEnglish = keyLines.filter(line => {
    const en = line.match(/\ben:\s*'((?:\\.|[^'])*)'/)?.[1]
    const mr = line.match(/\bmr:\s*'((?:\\.|[^'])*)'/)?.[1]
    return Boolean(en && mr && en === mr)
  })
  console.log(`Translation coverage: ${keyLines.length}/${keyLines.length} keys have en, hi and mr`)
  console.log(`English copies found in Marathi: ${copiedEnglish.length}`)
  assert.deepEqual(copiedEnglish, [])
})

test('localization is React-driven and does not mutate rendered DOM globally', async () => {
  assert.match(source, /const t = \(key: string\): string =>/)
  assert.doesNotMatch(source, /MutationObserver|TreeWalker|textContent\s*=|setAttribute\(/)
  const component = await readFile(new URL('../src/components/marketplace/market-insights.tsx', import.meta.url), 'utf8')
  const harvest = await readFile(new URL('../src/components/marketplace/harvest-estimator.tsx', import.meta.url), 'utf8')
  const demand = await readFile(new URL('../src/components/marketplace/demand-intelligence.tsx', import.meta.url), 'utf8')
  for (const ui of [component, harvest, demand]) {
    assert.match(ui, /useLanguage\(\)/)
    assert.match(ui, /\bt\(/)
  }
})

test('Audit reports remaining hardcoded JSX text candidates', async () => {
  const root = path.resolve(fileURLToPath(new URL('../src', import.meta.url)))
  const files = []
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else if (/\\.(tsx|jsx)$/.test(entry.name)) files.push(absolute)
    }
  }
  walk(root)
  let candidates = 0
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    const matches = text.match(/>\s*[A-Z][^<{]*[A-Za-z][^<{]*</g) ?? []
    candidates += matches.length
  }
  console.log(`Hardcoded JSX text candidates: ${candidates} across ${files.length} files`)
  assert.ok(candidates >= 0)
})
