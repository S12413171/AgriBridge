import nextEnv from '@next/env'
import { GoogleGenAI } from '@google/genai'

const { loadEnvConfig } = nextEnv
loadEnvConfig(process.cwd())

const generationPreference = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
]
const stableIdPattern = /^gemini-(?:\d+(?:\.\d+)?)-(?:flash|flash-lite)$/

function statusOf(error) {
  if (typeof error !== 'object' || error === null) return undefined
  const status = error.status ?? error.code
  if (typeof status === 'number') return status
  if (typeof status === 'string' && /^\d{3}$/.test(status)) return Number(status)
  return undefined
}

function describeFailure(error, context) {
  const status = statusOf(error)
  if (status === 401 || status === 403) return `${context}: invalid credentials or missing API permission.`
  if (status === 429) return `${context}: quota exhausted or rate limited. No retry was attempted.`
  if (status === 404) return `${context}: requested model or API endpoint is unavailable.`
  if (status === 408 || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))) {
    return `${context}: request timed out.`
  }
  if (status !== undefined && status >= 500) return `${context}: Gemini service returned HTTP ${status}.`
  if (error instanceof TypeError) return `${context}: network or connectivity failure.`
  if (status !== undefined && status >= 400) return `${context}: Gemini rejected the request (HTTP ${status}).`
  return `${context}: unexpected SDK or connectivity failure.`
}

function listModels(ai) {
  return (async () => {
    const models = []
    const pager = await ai.models.list({ config: { pageSize: 100 } })
    for await (const model of pager) models.push(model)
    return models
  })()
}

function chooseModel(models, configuredId, action, preference) {
  const available = models.filter((model) => {
    const name = model.name?.replace(/^models\//, '')
    return name && model.supportedActions?.includes(action)
  })
  if (configuredId) {
    if (action === 'generateContent' && (
      !stableIdPattern.test(configuredId)
      || /preview|experimental|latest/i.test(configuredId)
    )) {
      throw new Error('Configured generation model is not a stable Flash model identifier.')
    }
    const found = available.find((model) => model.name?.replace(/^models\//, '') === configuredId)
    if (!found) throw new Error(`Configured ${action} model is not listed as available.`)
    return found.name.replace(/^models\//, '')
  }

  if (action === 'generateContent') {
    for (const candidate of preference) {
      if (available.some((model) => model.name?.replace(/^models\//, '') === candidate)) return candidate
    }
    const stableFlash = available.find((model) => {
      const name = model.name?.replace(/^models\//, '') ?? ''
      return stableIdPattern.test(name) && !/preview|experimental/i.test(name)
    })
    if (stableFlash?.name) return stableFlash.name.replace(/^models\//, '')
    throw new Error('No stable Flash model supporting generateContent was listed.')
  }

  const embedding = available.find((model) => model.name?.replace(/^models\//, '') === 'gemini-embedding-001')
    ?? available.find((model) => model.name?.replace(/^models\//, '') === 'gemini-embedding-2')
  if (!embedding?.name) throw new Error('No supported Gemini embedding model was listed.')
  return embedding.name.replace(/^models\//, '')
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) {
    console.error('Configuration failed: GEMINI_API_KEY is missing from the server environment.')
    process.exitCode = 1
    return
  }

  const rawDimensions = process.env.GEMINI_EMBEDDING_DIMENSIONS?.trim() || '768'
  const dimensions = Number(rawDimensions)
  if (!Number.isInteger(dimensions) || dimensions < 128 || dimensions > 3072) {
    console.error('Configuration failed: GEMINI_EMBEDDING_DIMENSIONS must be an integer from 128 through 3072.')
    process.exitCode = 1
    return
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 20000,
      retryOptions: { attempts: 1 },
    },
  })

  let models
  try {
    models = await listModels(ai)
  } catch (error) {
    console.error(describeFailure(error, 'Model discovery failed'))
    process.exitCode = 1
    return
  }
  console.log(`Model discovery passed: received ${models.length} model entries.`)

  let generationModel
  let embeddingModel
  try {
    generationModel = chooseModel(
      models,
      process.env.GEMINI_GENERATION_MODEL?.trim(),
      'generateContent',
      generationPreference,
    )
    embeddingModel = chooseModel(
      models,
      process.env.GEMINI_EMBEDDING_MODEL?.trim(),
      'embedContent',
      [],
    )
  } catch (error) {
    console.error(`Model selection failed: ${error instanceof Error ? error.message : 'unavailable model configuration.'}`)
    process.exitCode = 1
    return
  }

  console.log(`Selected generation model: ${generationModel}`)
  console.log(`Selected embedding model: ${embeddingModel}`)

  try {
    const generated = await ai.models.generateContent({
      model: generationModel,
      contents: 'Reply with the single word OK.',
      config: { maxOutputTokens: 16, temperature: 0 },
    })
    if (!generated.text?.trim()) throw new Error('empty generation')
    console.log('Minimal text generation passed.')
  } catch (error) {
    console.error(describeFailure(error, 'Text generation failed'))
    process.exitCode = 1
    return
  }

  try {
    const embedded = await ai.models.embedContent({
      model: embeddingModel,
      contents: 'Minimal AgriBridge retrieval dimension verification.',
      config: {
        taskType: 'RETRIEVAL_QUERY',
        outputDimensionality: dimensions,
      },
    })
    const vector = embedded.embeddings?.[0]?.values
    if (!vector || vector.length !== dimensions || vector.some((value) => !Number.isFinite(value))) {
      console.error(`Embedding verification failed: expected ${dimensions} finite values, received ${vector?.length ?? 0}.`)
      process.exitCode = 1
      return
    }
    console.log(`Embedding request passed: verified ${vector.length} finite dimensions.`)
  } catch (error) {
    console.error(describeFailure(error, 'Embedding request failed'))
    process.exitCode = 1
  }
}

await main()
