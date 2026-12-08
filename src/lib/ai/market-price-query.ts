export const supportedMarketPriceCommodities = [
  'Tomato',
  'Onion',
  'Potato',
  'Brinjal',
  'Capsicum',
  'Bitter Gourd',
  'Pointed Gourd',
  'Carrot',
  'Cabbage',
  'Cauliflower',
] as const

export type MarketPriceCommodity = typeof supportedMarketPriceCommodities[number]

const commodityAliases: Array<{ commodity: MarketPriceCommodity; aliases: string[] }> = [
  { commodity: 'Tomato', aliases: ['tomato', 'tomatoes', 'tamatar', 'टमाटर', 'टोमॅटो', 'टोमॅटोचा', 'टोमॅटोची', 'टोमॅटोचे'] },
  { commodity: 'Onion', aliases: ['onion', 'onions', 'pyaz', 'pyaaz', 'kanda', 'कांदा', 'कांद्याचा', 'कांद्याची', 'कांद्याचे', 'प्याज', 'प्याज़', 'कांदा'] },
  { commodity: 'Potato', aliases: ['potato', 'potatoes', 'aloo', 'alu', 'batata', 'आलू', 'बटाटा', 'बटाट्याचा', 'बटाट्याची', 'बटाट्याचे'] },
  { commodity: 'Brinjal', aliases: ['brinjal', 'eggplant', 'aubergine', 'बैंगन', 'वांगी', 'वांगे'] },
  { commodity: 'Capsicum', aliases: ['capsicum', 'bell pepper', 'shimla mirch', 'शिमला मिर्च', 'ढोबळी मिरची'] },
  { commodity: 'Bitter Gourd', aliases: ['bitter gourd', 'bitter melon', 'karela', 'करेला', 'कारले'] },
  { commodity: 'Pointed Gourd', aliases: ['pointed gourd', 'parwal', 'parval', 'परवल', 'परवळ'] },
  { commodity: 'Carrot', aliases: ['carrot', 'carrots', 'gajar', 'गाजर'] },
  { commodity: 'Cabbage', aliases: ['cabbage', 'patta gobi', 'पत्ता गोभी', 'कोबी'] },
  { commodity: 'Cauliflower', aliases: ['cauliflower', 'phool gobi', 'फूल गोभी', 'फुलकोबी'] },
]

const districtAliases: Array<{ district: string; aliases: string[] }> = [
  { district: 'Ahilyanagar', aliases: ['Ahilyanagar', 'Ahmednagar', 'Ahmed Nagar', 'अहिल्यानगर', 'अहमदनगर'] },
  { district: 'Akola', aliases: ['Akola', 'अकोला'] },
  { district: 'Amravati', aliases: ['Amravati', 'Amarawati', 'अमरावती'] },
  { district: 'Beed', aliases: ['Beed', 'बीड'] },
  { district: 'Bhandara', aliases: ['Bhandara', 'भंडारा'] },
  { district: 'Buldhana', aliases: ['Buldhana', 'बुलढाणा'] },
  { district: 'Chandrapur', aliases: ['Chandrapur', 'चंद्रपूर'] },
  { district: 'Chhatrapati Sambhajinagar', aliases: ['Chhatrapati Sambhajinagar', 'Aurangabad', 'छत्रपती संभाजीनगर', 'औरंगाबाद'] },
  { district: 'Dharashiv', aliases: ['Dharashiv', 'Osmanabad', 'धाराशिव', 'उस्मानाबाद'] },
  { district: 'Dhule', aliases: ['Dhule', 'धुळे'] },
  { district: 'Gadchiroli', aliases: ['Gadchiroli', 'गडचिरोली'] },
  { district: 'Gondia', aliases: ['Gondia', 'गोंदिया'] },
  { district: 'Hingoli', aliases: ['Hingoli', 'हिंगोली'] },
  { district: 'Jalgaon', aliases: ['Jalgaon', 'जळगाव'] },
  { district: 'Jalna', aliases: ['Jalna', 'Jalana', 'जालना'] },
  { district: 'Kolhapur', aliases: ['Kolhapur', 'कोल्हापूर'] },
  { district: 'Latur', aliases: ['Latur', 'लातूर'] },
  { district: 'Mumbai City', aliases: ['Mumbai City', 'मुंबई शहर'] },
  { district: 'Mumbai Suburban', aliases: ['Mumbai Suburban', 'मुंबई उपनगर'] },
  { district: 'Nagpur', aliases: ['Nagpur', 'नागपूर'] },
  { district: 'Nanded', aliases: ['Nanded', 'नांदेड'] },
  { district: 'Nandurbar', aliases: ['Nandurbar', 'नंदुरबार'] },
  { district: 'Nashik', aliases: ['Nashik', 'Nasik', 'नाशिक'] },
  { district: 'Palghar', aliases: ['Palghar', 'पालघर'] },
  { district: 'Parbhani', aliases: ['Parbhani', 'परभणी'] },
  { district: 'Pune', aliases: ['Pune', 'पुणे'] },
  { district: 'Raigad', aliases: ['Raigad', 'रायगड'] },
  { district: 'Ratnagiri', aliases: ['Ratnagiri', 'रत्नागिरी'] },
  { district: 'Sangli', aliases: ['Sangli', 'सांगली'] },
  { district: 'Satara', aliases: ['Satara', 'सातारा'] },
  { district: 'Sindhudurg', aliases: ['Sindhudurg', 'सिंधुदुर्ग'] },
  { district: 'Solapur', aliases: ['Solapur', 'Sholapur', 'सोलापूर', 'शोलापूर'] },
  { district: 'Thane', aliases: ['Thane', 'ठाणे'] },
  { district: 'Wardha', aliases: ['Wardha', 'वर्धा'] },
  { district: 'Washim', aliases: ['Washim', 'Vashim', 'वाशिम'] },
  { district: 'Yavatmal', aliases: ['Yavatmal', 'यवतमाळ'] },
]

const priceTerms = /\b(?:price|prices|rate|rates|modal|cost|updated|update)\b|भाव|भावात|भावाचा|भावाची|बाजारभाव|किंमत|किंमती|कीमत|मूल्य|दर|दाम|अद्ययावत|अपडेट/iu
const marketTerms = /\b(?:market|mandi|agmarknet|government|today|current|latest|compare|comparison|highest|maximum|available markets?)\b|मंडी|बाजार|बाजारात|बाजारभाव|ताजे|ताजा|आज|सर्वाधिक|जास्त|तुलना|बाजारपेठ/iu
const comparisonTerms = /\b(?:compare|comparison|highest|maximum|top|across|available markets?)\b|तुलना|सर्वाधिक|सगळ्यात जास्त|सबसे ज्यादा|सबसे अधिक|जास्त/iu
const todayTerms = /\b(?:today|today's|current-day|this day)\b|आज|आजचा|आजची|आजचे/iu
const updatedTerms = /\b(?:updated|update|last synchronized|last synced|last sync|when was)\b|अद्ययावत|अपडेट|शेवटचे समक्रमण|कधी अपडेट/iu
const historicalTerms = /\b(?:historical|history|price history|yesterday|last week|last month|last \d+ days|previous day|previous month|on \d{1,4}(?:st|nd|rd|th)?(?:\s+\w+)?|between \d{4}-\d{2}-\d{2})\b|ऐतिहासिक|इतिहास|पिछले सप्ताह|पिछले महीने|पिछले दिनों|मागील आठवडा|मागील महिना|ऐतिहासिक/iu
const imageReferenceTerms = /\b(?:this|it|these|that|pictured|shown)\b|याचा|याची|याचे|इसका|इसकी|इसकी|यह/iu
const platformListingPriceTerms = /\b(?:my|our|listed|listing|listings|marketplace product|product listing|inventory|stock)\b/iu
const explicitGovernmentMarketTerms = /\b(?:agmarknet|mandi|government market|market price|market rate)\b|मंडी|सरकारी बाजार|बाजारभाव/iu
const latinWords = /^[a-z]+$/i

function normalizeText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function levenshteinAtMostOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false
  let leftIndex = 0
  let rightIndex = 0
  let edits = 0
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1
      rightIndex += 1
      continue
    }
    edits += 1
    if (edits > 1) return false
    if (left.length > right.length) leftIndex += 1
    else if (right.length > left.length) rightIndex += 1
    else {
      leftIndex += 1
      rightIndex += 1
    }
  }
  if (leftIndex < left.length || rightIndex < right.length) edits += 1
  return edits <= 1
}

function aliasMatches(text: string, alias: string): boolean {
  const normalizedText = ` ${normalizeText(text)} `
  const normalizedAlias = normalizeText(alias)
  if (` ${normalizedText.trim()} `.includes(` ${normalizedAlias} `)) return true
  if (normalizedAlias.includes(' ') || !latinWords.test(normalizedAlias)) return false
  const tokens = normalizedText.trim().split(/\s+/)
  return normalizedAlias.length >= 5
    && tokens.some(token => latinWords.test(token) && levenshteinAtMostOne(token, normalizedAlias))
}

export function recognizeMarketPriceCommodities(text: string): MarketPriceCommodity[] {
  const matches = commodityAliases
    .filter(({ aliases }) => aliases.some(alias => aliasMatches(text, alias)))
    .map(({ commodity }) => commodity)
  return [...new Set(matches)]
}

export function recognizeMarketPriceCommodity(text: string): MarketPriceCommodity | null {
  const matches = recognizeMarketPriceCommodities(text)
  return matches.length === 1 ? matches[0] : null
}

export function resolveMarketPriceDistrict(text: string): string | null {
  const normalized = normalizeText(text)
  const matches = districtAliases
    .filter(({ aliases }) => aliases.some(alias => {
      const normalizedAlias = normalizeText(alias)
      if (!normalizedAlias) return false
      if (/^[a-z0-9 ]+$/.test(normalizedAlias)) {
        return (` ${normalized} `).includes(` ${normalizedAlias} `)
      }
      return normalized.includes(normalizedAlias)
    }))
    .map(({ district }) => district)
  return new Set(matches).size === 1 ? matches[0] : null
}

export function extractMarketPriceLocation(text: string): string | null {
  const stopWords = new Set([
    'market', 'markets', 'mandi', 'price', 'prices', 'rate', 'rates',
    'today', 'current', 'latest', 'modal', 'reported', 'available',
    'district', 'compare', 'comparison', 'highest', 'maximum',
  ])
  const candidates = [
    ...[...text.matchAll(/\b(?:in|at|from|near)\s+([\p{L}][\p{L}\s.-]{0,48})/giu)].map(match => match[1]),
    ...[...text.matchAll(/([\p{L}][\p{L}\s.-]{0,48}?)\s*(?:में|मध्ये|जिल्ह्यात|जिले में)/giu)].map(match => match[1]),
  ]
  for (const candidate of candidates) {
    const words = normalizeText(candidate).split(/\s+/).filter(Boolean)
    const locationWords: string[] = []
    for (const word of words) {
      if (stopWords.has(word)) break
      locationWords.push(word)
    }
    if (locationWords.length) return locationWords.join(' ')
  }
  return null
}

export function isMarketPriceFollowUp(question: string): boolean {
  return priceTerms.test(question) || updatedTerms.test(question)
    ? imageReferenceTerms.test(question)
    : false
}

export interface MarketPriceQuery {
  requested: boolean
  commodity: MarketPriceCommodity | null
  district: string | null
  compare: boolean
  highest: boolean
  asksToday: boolean
  asksUpdated: boolean
  asksHistorical: boolean
  imageRequest: boolean
}

export function parseMarketPriceQuery(
  question: string,
  options: { hasImage?: boolean; previousQuestion?: string } = {},
): MarketPriceQuery {
  const { hasImage = false, previousQuestion = '' } = options
  const commodity = recognizeMarketPriceCommodity(question)
    ?? (isMarketPriceFollowUp(question) ? recognizeMarketPriceCommodity(previousQuestion) : null)
  const priceQuestion = priceTerms.test(question)
    || /\b(?:what(?:'s| is)?|show|tell me).{0,35}\b(?:market|mandi|price|rate)\b/iu.test(question)
    || /\b(?:market|mandi).{0,35}\b(?:price|rate|भाव|किंमत)\b/iu.test(question)
    || hasImage && /\b(?:how much|worth|value)\b/iu.test(question)
  const contextualPriceQuestion = hasImage && priceQuestion
  const platformListingQuestion = platformListingPriceTerms.test(question)
    && !explicitGovernmentMarketTerms.test(question)
  const requested = !platformListingQuestion && priceQuestion && (
    marketTerms.test(question)
    || commodity !== null
    || contextualPriceQuestion
    || isMarketPriceFollowUp(question) && Boolean(previousQuestion)
  )
  return {
    requested,
    commodity,
    district: resolveMarketPriceDistrict(question)
      ?? (isMarketPriceFollowUp(question) ? resolveMarketPriceDistrict(previousQuestion) : null),
    compare: comparisonTerms.test(question),
    highest: /\b(?:highest|maximum|top|most expensive)\b|सर्वाधिक|सगळ्यात जास्त|सबसे ज्यादा|सबसे अधिक/iu.test(question),
    asksToday: todayTerms.test(question),
    asksUpdated: updatedTerms.test(question),
    asksHistorical: historicalTerms.test(question),
    imageRequest: contextualPriceQuestion,
  }
}
