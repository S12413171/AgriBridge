import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function transpileTypeScriptModule(path) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}

async function loadTypeScriptModule(path) {
  return import(await transpileTypeScriptModule(path))
}

const uploadLimitsUrl = await transpileTypeScriptModule('../src/lib/http/upload-limits.ts')
const uploadLimits = await import(uploadLimitsUrl)
const boundedFormDataSource = await readFile(
  new URL('../src/lib/http/bounded-form-data.ts', import.meta.url),
  'utf8',
)
const { outputText: boundedFormDataOutput } = ts.transpileModule(boundedFormDataSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const boundedFormData = await import(`data:text/javascript;base64,${Buffer.from(
  boundedFormDataOutput.replace(
    "from './upload-limits'",
    `from '${uploadLimitsUrl}'`,
  ),
).toString('base64')}`)
const imageHelpers = await loadTypeScriptModule('../src/lib/inventory/images.ts')
const qualityComponent = await readFile(
  new URL('../src/components/quality/quality-assessment.tsx', import.meta.url),
  'utf8',
)
const verificationComponent = await readFile(
  new URL('../src/components/logistics/consignment-verification.tsx', import.meta.url),
  'utf8',
)
const farmerProducts = await readFile(
  new URL('../src/app/farmer/products/page.tsx', import.meta.url),
  'utf8',
)
const qualityPredictApi = await readFile(
  new URL('../src/app/api/quality/predict/route.ts', import.meta.url),
  'utf8',
)
const verificationAssessmentApi = await readFile(
  new URL('../src/app/api/logistics/verification-assessment/route.ts', import.meta.url),
  'utf8',
)
const verificationSubmissionApi = await readFile(
  new URL('../src/app/api/logistics/verifications/route.ts', import.meta.url),
  'utf8',
)
const inventoryApi = await readFile(
  new URL('../src/app/api/inventory/route.ts', import.meta.url),
  'utf8',
)

test('shares the 4 MiB file limit and bounded multipart request ceiling', () => {
  assert.equal(uploadLimits.MAX_IMAGE_UPLOAD_BYTES, 4 * 1024 * 1024)
  assert.equal(uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES, 4_259_840)
  assert.equal(
    uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES,
    uploadLimits.MAX_IMAGE_UPLOAD_BYTES + uploadLimits.MULTIPART_OVERHEAD_BYTES,
  )
  assert.ok(uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES < 4_500_000)
  assert.equal(uploadLimits.isImageUploadTooLarge(uploadLimits.MAX_IMAGE_UPLOAD_BYTES), false)
  assert.equal(uploadLimits.isImageUploadTooLarge(uploadLimits.MAX_IMAGE_UPLOAD_BYTES + 1), true)
  assert.equal(
    uploadLimits.IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
    'Image upload exceeds 4 MiB (4,194,304 bytes).',
  )
})

test('accepts a maximum-size image when multipart overhead stays within the request ceiling', async () => {
  const fileSize = uploadLimits.MAX_IMAGE_UPLOAD_BYTES
  const targetRequestSize = uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES
  const makeForm = (padding) => {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(fileSize)], { type: 'image/jpeg' }), 'produce.jpg')
    form.append('metadata', padding)
    return form
  }
  const baseRequest = new Request('http://localhost/upload', {
    method: 'POST',
    body: makeForm(''),
  })
  const baseSize = (await baseRequest.clone().arrayBuffer()).byteLength
  const paddingSize = targetRequestSize - baseSize
  assert.ok(paddingSize >= 0)

  const request = new Request('http://localhost/upload', {
    method: 'POST',
    body: makeForm('x'.repeat(paddingSize)),
  })
  assert.equal((await request.clone().arrayBuffer()).byteLength, targetRequestSize)
  const result = await boundedFormData.readBoundedFormData(
    request,
    fileSize,
    uploadLimits.MULTIPART_OVERHEAD_BYTES,
  )

  assert.equal(result.status, null)
  assert.equal(result.formData.get('file').size, fileSize)
})

test('rejects a declared Content-Length above the configured multipart ceiling', async () => {
  const request = {
    url: 'http://localhost/upload',
    headers: new Headers({
      'content-type': 'multipart/form-data; boundary=test-boundary',
      'content-length': String(uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES + 1),
    }),
    body: new ReadableStream({
      start(controller) {
        controller.close()
      },
    }),
  }
  const result = await boundedFormData.readBoundedFormData(
    request,
    uploadLimits.MAX_IMAGE_UPLOAD_BYTES,
    uploadLimits.MULTIPART_OVERHEAD_BYTES,
  )

  assert.equal(result.status, 413)
  assert.equal(
    result.error,
    'Multipart request exceeds 4259840 bytes (payload limit 4194304 bytes, overhead allowance 65536 bytes).',
  )
})

test('rejects streamed request bodies above the configured multipart ceiling', async () => {
  const request = {
    url: 'http://localhost/upload',
    headers: new Headers({ 'content-type': 'multipart/form-data; boundary=test-boundary' }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(uploadLimits.MAX_IMAGE_MULTIPART_REQUEST_BYTES + 1))
        controller.close()
      },
    }),
  }
  const result = await boundedFormData.readBoundedFormData(
    request,
    uploadLimits.MAX_IMAGE_UPLOAD_BYTES,
    uploadLimits.MULTIPART_OVERHEAD_BYTES,
  )

  assert.equal(result.status, 413)
  assert.match(result.error, /4259840 bytes/)
})

test('preserves malformed multipart handling', async () => {
  const request = new Request('http://localhost/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=test-boundary' },
    body: 'not a multipart body',
  })
  const result = await boundedFormData.readBoundedFormData(request, 1024, 0)

  assert.equal(result.status, 400)
  assert.equal(result.error, 'Invalid product form data')
})

test('rejects oversized selections before quality, verification, or inventory requests', () => {
  assert.match(qualityComponent, /isImageUploadTooLarge\(selected\.size\)/)
  assert.match(verificationComponent, /isImageUploadTooLarge\(file\.size\)/)
  assert.match(farmerProducts, /isImageUploadTooLarge\(produceImage\.size\)/)
})

test('backend routes independently enforce the shared file and multipart request limits', () => {
  assert.match(qualityPredictApi, /isQualityUploadTooLarge\(image\.size\)/)
  assert.match(verificationAssessmentApi, /isQualityUploadTooLarge\(image\.size\)/)
  assert.match(verificationSubmissionApi, /isImageUploadTooLarge\(file\.size\)/)
  assert.match(inventoryApi, /isImageUploadTooLarge\(file\.size\)/)
  for (const route of [qualityPredictApi, verificationAssessmentApi, verificationSubmissionApi]) {
    assert.match(route, /error: error\.message[\s\S]*status: 413/)
  }
})

test('parses unrelated multipart forms within their caller-configured byte limit', async () => {
  const form = new FormData()
  form.append('file', new Blob(['small image']), 'sample.jpg')
  const request = new Request('http://localhost/upload', { method: 'POST', body: form })
  const result = await boundedFormData.readBoundedFormData(request, 1024, 0)

  assert.equal(result.status, null)
  assert.ok(result.formData)
  assert.equal(result.formData.get('file').name, 'sample.jpg')
})

test('accepts only image signatures matching the declared media type', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00])
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  assert.equal(imageHelpers.getUploadedImageExtension('image/jpeg', jpeg), 'jpg')
  assert.equal(imageHelpers.getUploadedImageExtension('image/png', jpeg), null)
  assert.equal(imageHelpers.getUploadedImageExtension('image/png', png), 'png')
})
