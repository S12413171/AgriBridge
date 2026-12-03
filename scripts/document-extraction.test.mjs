import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { extractDocumentPages } from '../src/lib/ai/document-extraction.ts'

function createTextPdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'ascii')
}

test('extracts HTML headings and visible text without script/style content', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agribridge-extract-'))
  try {
    const path = join(directory, 'source.html')
    await writeFile(path, '<html><style>hidden style</style><body><h2>Handling</h2><p>Tomato &amp; onion.</p><script>hidden script</script></body></html>')
    const pages = await extractDocumentPages(path)
    assert.equal(pages.length, 1)
    assert.equal(pages[0].pageNumber, null)
    assert.match(pages[0].text, /## Handling/)
    assert.match(pages[0].text, /Tomato & onion/)
    assert.doesNotMatch(pages[0].text, /hidden/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('extracts text PDF pages and explicitly rejects PDFs with no extractable text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agribridge-pdf-'))
  try {
    const textPath = join(directory, 'text.pdf')
    const emptyPath = join(directory, 'empty.pdf')
    await writeFile(textPath, createTextPdf('Tomato handling guide'))
    await writeFile(emptyPath, createTextPdf(''))
    const pages = await extractDocumentPages(textPath)
    assert.equal(pages[0].pageNumber, 1)
    assert.match(pages[0].text, /Tomato handling guide/)
    await assert.rejects(() => extractDocumentPages(emptyPath), /no text|usable text/i)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
