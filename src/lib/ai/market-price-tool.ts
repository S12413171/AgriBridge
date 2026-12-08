import 'server-only'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { TrustedRole } from '@/lib/auth/server'
import { COMMODITIES, normalizeMarketKey, observationFreshness } from '@/lib/market-prices/agmarknet'
import type { AssistantLanguage } from './assistant-page-context'
import { extractMarketPriceLocation, parseMarketPriceQuery } from './market-price-query'
import { AssistantPlatformToolError } from './platform-tools'
import type { PlatformResultField, PlatformResultRecord } from './types'

const numericValue = z.union([
  z.number(),
  z.string().regex(/^-?\d+(?:\.\d+)?$/),
]).transform(Number).refine(Number.isFinite)

const observationSchema = z.object({
  source: z.string().min(1),
  district: z.string().min(1),
  market: z.string().min(1),
  market_key: z.string().min(1),
  commodity: z.enum(COMMODITIES),
  variety: z.string().nullable(),
  grade: z.string().nullable(),
  reporting_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  min_price: numericValue,
  max_price: numericValue,
  modal_price: numericValue,
  price_unit: z.literal('unverified'),
  last_synchronized_at: z.string().nullable(),
}).strict().superRefine((row, context) => {
  if (row.min_price > row.max_price || row.modal_price < row.min_price || row.modal_price > row.max_price) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Market observation prices are inconsistent.' })
  }
})

type MarketObservation = z.output<typeof observationSchema>

export interface MarketPriceLookupResult {
  status: 'answered' | 'insufficient_evidence' | 'unsupported'
  answer: string
  summary: string
  records: readonly PlatformResultRecord[]
  retrievedAt: string
  evidenceId: string
  title: string
}

function getTodayIST(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}-${parts.find(part => part.type === 'day')?.value}`
}

function normalizedLocation(value: string): string {
  return normalizeMarketKey(value).normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function containsName(question: string, value: string): boolean {
  const normalizedQuestion = ` ${normalizedLocation(question)} `
  const normalizedValue = normalizedLocation(value)
  return Boolean(normalizedValue && normalizedQuestion.includes(` ${normalizedValue} `))
}

function deduplicateLatest(rows: readonly MarketObservation[]): MarketObservation[] {
  const latest = new Map<string, MarketObservation>()
  for (const row of rows) {
    const key = [row.district, row.market_key, row.variety ?? '', row.grade ?? ''].join('|')
    const existing = latest.get(key)
    if (!existing || row.reporting_date > existing.reporting_date) latest.set(key, row)
  }
  return [...latest.values()]
}

function localized(language: AssistantLanguage, messages: { en: string; hi: string; mr: string }): string {
  return messages[language]
}

function field(name: string, value: string | number | null): PlatformResultField {
  return { name, value }
}

function observationRecord(row: MarketObservation, today: string, language: AssistantLanguage): PlatformResultRecord {
  const freshness = observationFreshness(row.reporting_date, today)
  const reportedStatus = freshness === 'reported_today'
    ? localized(language, { en: 'Reported today (India)', hi: 'आज रिपोर्ट किया गया (भारत)', mr: 'आज नोंदवलेले (भारत)' })
    : freshness === 'recent_report'
      ? localized(language, { en: `Recent report; ${row.reporting_date} is not today`, hi: `हाल की रिपोर्ट; ${row.reporting_date} आज की तारीख नहीं है`, mr: `अलीकडील नोंद; ${row.reporting_date} ही आजची तारीख नाही` })
      : freshness === 'stale_report'
        ? localized(language, { en: `Stale report; ${row.reporting_date} is not today`, hi: `पुरानी रिपोर्ट; ${row.reporting_date} आज की तारीख नहीं है`, mr: `जुनी नोंद; ${row.reporting_date} ही आजची तारीख नाही` })
        : localized(language, { en: `Future-dated report (${row.reporting_date}); verify source data`, hi: `भविष्य की तारीख वाली रिपोर्ट (${row.reporting_date}); स्रोत डेटा जाँचें`, mr: `भविष्यातील दिनांकाची नोंद (${row.reporting_date}); स्रोत डेटा तपासा` })
  const labels = language === 'hi'
    ? {
      commodity: 'फसल', district: 'जिला', market: 'बाज़ार', variety: 'किस्म', grade: 'ग्रेड',
      minimum: 'न्यूनतम (जैसा रिपोर्ट किया गया)', maximum: 'अधिकतम (जैसा रिपोर्ट किया गया)',
      modal: 'मॉडल (जैसा रिपोर्ट किया गया)', reportDate: 'रिपोर्ट की तारीख', freshness: 'आज की स्थिति',
      synchronized: 'अंतिम सिंक समय', source: 'सरकारी डेटा स्रोत', unit: 'मूल्य इकाई सत्यापन',
    }
    : language === 'mr'
      ? {
        commodity: 'पीक', district: 'जिल्हा', market: 'बाजार', variety: 'जात', grade: 'ग्रेड',
        minimum: 'किमान (नोंदीनुसार)', maximum: 'कमाल (नोंदीनुसार)',
        modal: 'मोडल (नोंदीनुसार)', reportDate: 'नोंद तारीख', freshness: 'आजची स्थिती',
        synchronized: 'शेवटची समक्रमण वेळ', source: 'सरकारी डेटा स्रोत', unit: 'किंमत एकक पडताळणी',
      }
      : {
        commodity: 'Commodity', district: 'District', market: 'Market', variety: 'Variety', grade: 'Grade',
        minimum: 'Minimum (reported value)', maximum: 'Maximum (reported value)',
        modal: 'Modal (reported value)', reportDate: 'Reporting date', freshness: 'Today status',
        synchronized: 'Last synchronization time', source: 'Government data source', unit: 'Price-unit verification',
      }
  return {
    label: `${row.commodity} — ${row.district}, ${row.market}`,
    fields: [
      field(labels.commodity, row.commodity),
      field(labels.district, row.district),
      field(labels.market, row.market),
      field(labels.variety, row.variety),
      field(labels.grade, row.grade),
      field(labels.minimum, row.min_price),
      field(labels.maximum, row.max_price),
      field(labels.modal, row.modal_price),
      field(labels.reportDate, row.reporting_date),
      field(labels.freshness, reportedStatus),
      field(labels.synchronized, row.last_synchronized_at),
      field(labels.source, row.source),
      field(labels.unit, 'unverified; raw values only, no conversion'),
    ],
  }
}

function result(
  status: MarketPriceLookupResult['status'],
  answer: string,
  summary: string,
  records: readonly PlatformResultRecord[] = [],
): MarketPriceLookupResult {
  return {
    status,
    answer,
    summary,
    records,
    retrievedAt: new Date().toISOString(),
    evidenceId: 'live:agmarknet-market-prices',
    title: 'Government market-price observations (AGMARKNET)',
  }
}

function noCommodityResult(language: AssistantLanguage): MarketPriceLookupResult {
  const answer = localized(language, {
    en: `Which commodity should I look up? Available government market-price records cover ${COMMODITIES.join(', ')}.`,
    hi: `आप किस फसल का भाव जानना चाहते हैं? उपलब्ध सरकारी मंडी रिकॉर्ड में ${COMMODITIES.join(', ')} शामिल हैं।`,
    mr: `कोणत्या पिकाचा बाजारभाव पाहू? उपलब्ध सरकारी बाजार नोंदींमध्ये ${COMMODITIES.join(', ')} समाविष्ट आहेत.`,
  })
  return result('insufficient_evidence', answer, answer)
}

function noObservationsResult(
  language: AssistantLanguage,
  commodity: string,
  district: string | null,
): MarketPriceLookupResult {
  const location = district
    ? localized(language, { en: ` in ${district}`, hi: ` ${district} में`, mr: ` ${district} मध्ये` })
    : ''
  const answer = localized(language, {
    en: `No stored AGMARKNET observations were found for ${commodity}${location}. This means no matching observation is currently available; no price has been inferred.`,
    hi: `${commodity}${location} के लिए AGMARKNET में कोई संग्रहीत भाव रिकॉर्ड नहीं मिला। इसका अर्थ है कि अभी कोई मेल खाता रिकॉर्ड उपलब्ध नहीं है; कोई भाव अनुमानित नहीं किया गया।`,
    mr: `${commodity}${location} साठी AGMARKNET मध्ये साठवलेली नोंद आढळली नाही. सध्या जुळणारी नोंद उपलब्ध नाही; कोणताही भाव अंदाजाने दिलेला नाही.`,
  })
  return result('insufficient_evidence', answer, answer)
}

function unsupportedMarketResult(
  language: AssistantLanguage,
  location: string,
  commodity: string,
  rows: readonly MarketObservation[],
): MarketPriceLookupResult {
  const available = [...new Set(rows.map(row => `${row.market}, ${row.district}`))].slice(0, 5)
  const options = available.length ? ` Available matching market options: ${available.join('; ')}.` : ''
  const answer = localized(language, {
    en: `“${location}” does not match an available market identity in the returned ${commodity} observations.${options} Please choose one of the listed markets or ask for a supported district.`,
    hi: `“${location}” उपलब्ध ${commodity} रिकॉर्ड में किसी बाज़ार पहचान से मेल नहीं खाता।${options ? ` उपलब्ध बाज़ार: ${available.join('; ')}।` : ''} कृपया सूची में से बाज़ार चुनें या उपलब्ध जिले के बारे में पूछें।`,
    mr: `“${location}” उपलब्ध ${commodity} नोंदींमधील बाजार ओळखीशी जुळत नाही.${options ? ` उपलब्ध बाजार: ${available.join('; ')}.` : ''} कृपया यादीतील बाजार निवडा किंवा उपलब्ध जिल्हा विचारा.`,
  })
  return result('unsupported', answer, answer)
}

function compareRows(
  rows: readonly MarketObservation[],
  language: AssistantLanguage,
  highest: boolean,
  asksToday: boolean,
  asksUpdated: boolean,
  today: string,
): { answer: string; summary: string; records: PlatformResultRecord[] } {
  const ordered = [...rows].sort((left, right) => highest
    ? right.modal_price - left.modal_price
      || right.reporting_date.localeCompare(left.reporting_date)
    : right.reporting_date.localeCompare(left.reporting_date)
      || left.district.localeCompare(right.district)
      || left.market.localeCompare(right.market))
  const visible = ordered.slice(0, 10)
  const records = visible.map(row => observationRecord(row, today, language))
  const todayRows = visible.filter(row => row.reporting_date === today).length
  const todayNote = asksToday && !todayRows
    ? localized(language, {
      en: `No observation in this result set is dated today (${today}); the rows below are the latest available reports, not today's prices. `,
      hi: `इस परिणाम में कोई रिकॉर्ड आज (${today}) की तारीख का नहीं है; नीचे नवीनतम उपलब्ध रिपोर्ट हैं, आज के भाव नहीं। `,
      mr: `या निकालात आजच्या (${today}) तारखेची नोंद नाही; खालील नोंदी नवीनतम उपलब्ध आहेत, आजचे भाव नाहीत. `,
    })
    : ''
  const updateNote = asksUpdated
    ? localized(language, {
      en: `Last synchronization time (separate from the market reporting date): ${visible.map(row => `${row.market}, ${row.district}: ${row.last_synchronized_at ?? 'not provided'}; reported ${row.reporting_date}`).join('; ')}. `,
      hi: `अंतिम सिंक समय (बाज़ार रिपोर्ट की तारीख से अलग): ${visible.map(row => `${row.market}, ${row.district}: ${row.last_synchronized_at ?? 'उपलब्ध नहीं'}; रिपोर्ट ${row.reporting_date}`).join('; ')}। `,
      mr: `शेवटची समक्रमण वेळ (बाजार नोंद तारखेपेक्षा वेगळी): ${visible.map(row => `${row.market}, ${row.district}: ${row.last_synchronized_at ?? 'दिलेली नाही'}; नोंद ${row.reporting_date}`).join('; ')}. `,
    })
    : ''
  if (highest && visible[0]) {
    const winner = visible[0]
    const answer = localized(language, {
      en: `${todayNote}The highest stored numeric modal value in the bounded set of up to 500 fetched observations is ${winner.modal_price} for ${winner.commodity} at ${winner.market}, ${winner.district} (reported ${winner.reporting_date}); this is not a guaranteed maximum across every stored observation. This compares raw recorded values only: the source marks the price unit unverified, so they are not unit-normalized or confirmed comparable. The reported minimum, maximum, source and synchronization time are shown below. ${updateNote}`,
      hi: `${todayNote}अधिकतम 500 प्राप्त रिकॉर्ड के सीमित समूह में सबसे बड़ा संग्रहीत संख्यात्मक मॉडल मूल्य ${winner.district} के ${winner.market} में ${winner.commodity} के लिए ${winner.modal_price} है (रिपोर्ट तारीख ${winner.reporting_date}); यह सभी संग्रहीत रिकॉर्डों का निश्चित अधिकतम नहीं है। यह केवल दर्ज कच्चे मूल्यों की तुलना है: स्रोत में इकाई अप्रमाणित है, इसलिए इन्हें इकाई के अनुसार सामान्यीकृत या तुलनीय प्रमाणित नहीं किया गया है। न्यूनतम, अधिकतम, स्रोत और सिंक समय नीचे हैं। ${updateNote}`,
      mr: `${todayNote}प्राप्त केलेल्या कमाल 500 नोंदींच्या मर्यादित संचातील सर्वाधिक साठवलेले संख्यात्मक मोडल मूल्य ${winner.district} मधील ${winner.market} येथे ${winner.commodity} साठी ${winner.modal_price} आहे (नोंद तारीख ${winner.reporting_date}); हे सर्व साठवलेल्या नोंदींमधील निश्चित कमाल नाही. ही फक्त कच्च्या नोंदवलेल्या मूल्यांची तुलना आहे: स्रोतामध्ये एकक अप्रमाणित आहे, त्यामुळे मूल्ये एककानुसार रूपांतरित किंवा तुलनायोग्य असल्याची पुष्टी नाही. किमान, कमाल, स्रोत आणि समक्रमण वेळ खाली दिली आहे. ${updateNote}`,
    })
    return {
      answer,
      summary: localized(language, {
        en: `Highest raw modal value among up to ${visible.length} latest returned report(s); price units are unverified and values are not normalized.`,
        hi: `अधिकतम ${visible.length} नवीनतम रिपोर्टों में सबसे बड़ा कच्चा मॉडल मूल्य; मूल्य इकाइयाँ अप्रमाणित हैं और मूल्यों का सामान्यीकरण नहीं किया गया है।`,
        mr: `कमाल ${visible.length} नवीनतम नोंदींमधील सर्वाधिक कच्चे मोडल मूल्य; किंमत एकके अप्रमाणित आहेत आणि मूल्यांचे रूपांतर केलेले नाही.`,
      }),
      records,
    }
  }
  const summary = localized(language, {
    en: `Showing up to ${visible.length} latest available ${visible.length === 1 ? 'observation' : 'observations'} from a bounded fetch of at most 500 AGMARKNET rows. Each row is reported separately by market, variety and grade; values have not been combined.`,
    hi: `AGMARKNET से अधिकतम 500 रिकॉर्ड की सीमित प्राप्ति में से ${visible.length} नवीनतम उपलब्ध रिपोर्टें दिखाई गई हैं। प्रत्येक रिकॉर्ड बाज़ार, किस्म और ग्रेड के अनुसार अलग है; मूल्यों को जोड़ा नहीं गया है।`,
    mr: `AGMARKNET मधील कमाल 500 नोंदींच्या मर्यादित प्राप्तीतून ${visible.length} नवीनतम उपलब्ध नोंदी दाखवल्या आहेत. प्रत्येक नोंद बाजार, जात आणि ग्रेडनुसार स्वतंत्र आहे; मूल्ये एकत्र केलेली नाहीत.`,
  })
  const answer = `${todayNote}${summary} ${updateNote}${localized(language, {
    en: 'The source marks price units unverified; displayed values are raw and no conversion or revenue estimate is made.',
    hi: 'स्रोत में मूल्य इकाइयाँ अप्रमाणित हैं; दिखाई गई संख्याएँ मूल रिकॉर्ड की हैं, कोई रूपांतरण या राजस्व अनुमान नहीं किया गया है।',
    mr: 'स्रोतामध्ये किंमत एकके अप्रमाणित आहेत; दाखवलेली मूल्ये कच्च्या नोंदीतील आहेत, कोणतेही रूपांतर किंवा महसूल अंदाज केलेला नाही.',
  })}`
  return { answer, summary, records }
}

export async function executeMarketPriceLookup(
  supabase: SupabaseClient,
  role: TrustedRole,
  question: string,
  language: AssistantLanguage,
  commodityOverride?: string,
): Promise<MarketPriceLookupResult> {
  if (!['farmer', 'buyer', 'admin'].includes(role)) {
    throw new AssistantPlatformToolError('authorization', 'Market-price lookup requires an authenticated AgriBridge role.')
  }
  const query = parseMarketPriceQuery(question)
  const commodity = commodityOverride
    ? COMMODITIES.find(item => item.toLocaleLowerCase() === commodityOverride.toLocaleLowerCase())
    : query.commodity
  if (!commodity) return noCommodityResult(language)
  if (query.asksHistorical) {
    const answer = localized(language, {
      en: 'This assistant lookup only returns the latest available AGMARKNET observations. Historical research must use its separately authorized Market Insights access; I have not queried historical research data.',
      hi: 'यह सहायक केवल नवीनतम उपलब्ध AGMARKNET रिकॉर्ड दिखाता है। ऐतिहासिक शोध के लिए अलग से अधिकृत Market Insights पहुँच आवश्यक है; मैंने ऐतिहासिक शोध डेटा नहीं देखा।',
      mr: 'हा सहाय्यक फक्त नवीनतम उपलब्ध AGMARKNET नोंदी दाखवतो. ऐतिहासिक संशोधनासाठी स्वतंत्र अधिकृत Market Insights प्रवेश आवश्यक आहे; मी ऐतिहासिक संशोधन डेटा शोधलेला नाही.',
    })
    return result('insufficient_evidence', answer, answer)
  }

  const { data, error } = await supabase.rpc('get_public_market_price_observations', {
    p_commodity: commodity,
    p_district: query.district,
    p_market_key: null,
    p_from: null,
    p_to: null,
    p_limit: 500,
  })
  if (error) {
    if (error.code === '42501') {
      throw new AssistantPlatformToolError('authorization', 'The authenticated account is not authorized to read government market observations.')
    }
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new AssistantPlatformToolError('migration', 'Government market-price reads require the owner-approved public observation RPC.')
    }
    throw new AssistantPlatformToolError('query', 'Unable to retrieve government market-price observations.')
  }
  const parsedRows = z.array(observationSchema).safeParse(data)
  if (!parsedRows.success) {
    throw new AssistantPlatformToolError('result', 'The government market-price query returned an invalid observation.')
  }
  const observations = parsedRows.data
  if (!observations.length) return noObservationsResult(language, commodity, query.district)

  let selected = observations
  const requestedLocation = extractMarketPriceLocation(question)
  if (query.district) {
    const explicitMarketName = /\b(?:APMC|market named|mandi)\b|बाजार समिती|मंडी/iu.test(question)
    const mentionedMarket = observations.filter(row => (
      containsName(question, row.market)
      && (explicitMarketName || normalizedLocation(row.market) !== normalizedLocation(query.district!))
    ))
    if (mentionedMarket.length && (explicitMarketName || new Set(mentionedMarket.map(row => row.market_key)).size === 1)) {
      selected = observations.filter(row => row.market_key === mentionedMarket[0].market_key)
    }
  } else if (requestedLocation) {
    const marketMatches = observations.filter(row => (
      containsName(question, row.market)
      || normalizedLocation(row.market_key) === normalizedLocation(requestedLocation)
    ))
    const marketKeys = [...new Set(marketMatches.map(row => row.market_key))]
    const districts = [...new Set(marketMatches.map(row => row.district))]
    if (marketKeys.length === 1 && districts.length === 1) {
      selected = marketMatches
    } else if (marketKeys.length > 1 || districts.length > 1) {
      const options = [...new Set(marketMatches.map(row => `${row.market}, ${row.district}`))].slice(0, 5)
      const answer = localized(language, {
        en: `“${requestedLocation}” matches more than one available market identity. Please specify a district or market. Matches: ${options.join('; ')}.`,
        hi: `“${requestedLocation}” एक से अधिक उपलब्ध बाज़ार पहचान से मेल खाता है। कृपया जिला या बाज़ार स्पष्ट करें। विकल्प: ${options.join('; ')}।`,
        mr: `“${requestedLocation}” एकापेक्षा अधिक उपलब्ध बाजार ओळखींशी जुळते. कृपया जिल्हा किंवा बाजार स्पष्ट करा. पर्याय: ${options.join('; ')}.`,
      })
      return result('insufficient_evidence', answer, answer)
    } else {
      return unsupportedMarketResult(language, requestedLocation, commodity, observations)
    }
  }

  const latest = deduplicateLatest(selected)
  if (!latest.length) return noObservationsResult(language, commodity, query.district)
  const comparison = compareRows(latest, language, query.highest, query.asksToday, query.asksUpdated, getTodayIST())
  return result('answered', comparison.answer, comparison.summary, comparison.records)
}
