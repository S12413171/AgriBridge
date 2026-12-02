import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function loadTypeScriptModule(path) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

const boundedFormData = await loadTypeScriptModule('../src/lib/http/bounded-form-data.ts')
const imageHelpers = await loadTypeScriptModule('../src/lib/inventory/images.ts')

test('parses multipart forms only within the configured byte limit', async () => {
  const form = new FormData()
  form.append('file', new Blob(['small image']), 'sample.jpg')
  const request = new Request('http://localhost/upload', { method: 'POST', body: form })
  const result = await boundedFormData.readBoundedFormData(request, 1024, 0)

  assert.equal(result.status, null)
  assert.ok(result.formData)
  assert.equal(result.formData.get('file').name, 'sample.jpg')
})

test('rejects multipart streams exceeding the configured byte limit', async () => {
  const request = new Request('http://localhost/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=test-boundary' },
    body: new Uint8Array(100),
  })
  const result = await boundedFormData.readBoundedFormData(request, 1, 0)

  assert.equal(result.status, 413)
  assert.equal(result.formData, null)
})

test('accepts only image signatures matching the declared media type', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00])
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  assert.equal(imageHelpers.getUploadedImageExtension('image/jpeg', jpeg), 'jpg')
  assert.equal(imageHelpers.getUploadedImageExtension('image/png', jpeg), null)
  assert.equal(imageHelpers.getUploadedImageExtension('image/png', png), 'png')
})
