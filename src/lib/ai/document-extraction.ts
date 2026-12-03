import { readFile, stat } from 'node:fs/promises'
import { PDFParse } from 'pdf-parse'
import { normalizeExtractedText, type ExtractedPage } from './knowledge-base'

const maxDocumentBytes = 20 * 1024 * 1024

function decodeHtmlEntities(value: string): string {
  const namedEntities: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  }
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const number = code[1]?.toLowerCase() === 'x'
        ? Number.parseInt(code.slice(2), 16)
        : Number.parseInt(code.slice(1), 10)
      return Number.isFinite(number) && number > 0 && number <= 0x10ffff
        ? String.fromCodePoint(number)
        : entity
    }
    return namedEntities[code.toLowerCase()] ?? entity
  })
}

function extractHtmlText(markup: string): string {
  return decodeHtmlEntities(markup
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_tag, level: string, text: string) => (
      `\n${'#'.repeat(Number(level))} ${text.replace(/<[^>]*>/g, ' ')}\n`
    ))
    .replace(/<\/(p|div|section|article|li|tr|br|hr|pre|blockquote)\s*>/gi, '\n\n')
    .replace(/<[^>]*>/g, ' '))
}

export async function extractDocumentPages(filePath: string): Promise<ExtractedPage[]> {
  const fileStats = await stat(filePath)
  if (!fileStats.isFile()) throw new Error('Knowledge document path does not refer to a regular file.')
  if (fileStats.size === 0) throw new Error('Knowledge document is empty.')
  if (fileStats.size > maxDocumentBytes) {
    throw new Error('Knowledge document exceeds the 20 MB extraction limit.')
  }
  const bytes = await readFile(filePath)
  if (bytes.length === 0) throw new Error('Knowledge document is empty.')
  if (bytes.length > maxDocumentBytes) throw new Error('Knowledge document exceeds the 20 MB extraction limit.')

  const extension = filePath.split('.').pop()?.toLowerCase()
  if (extension === 'pdf') {
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('Knowledge document is not a valid PDF file.')
    }
    const parser = new PDFParse({ data: bytes })
    try {
      const result = await parser.getText()
      const pages = result.pages
        .flatMap((page, index) => page.text.trim()
          ? [{ pageNumber: index + 1, text: normalizeExtractedText(page.text) }]
          : [])
      if (pages.length === 0) throw new Error('PDF extraction found no text; scanned or empty PDFs are not ingested.')
      return pages
    } finally {
      await parser.destroy()
    }
  }

  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Knowledge document is not valid UTF-8 text.')
  }
  if (extension === 'html' || extension === 'htm') text = extractHtmlText(text)
  if (extension !== 'md' && extension !== 'markdown' && extension !== 'txt'
    && extension !== 'text' && extension !== 'html' && extension !== 'htm') {
    throw new Error(`Unsupported knowledge document extension: .${extension ?? '(none)'}`)
  }
  return [{ pageNumber: null, text: normalizeExtractedText(text) }]
}
