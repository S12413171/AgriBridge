import type { AssistantQueryKind, AssistantRole, KnowledgeCategory } from './types'
import { parseMarketPriceQuery } from './market-price-query'

export type PlatformToolName =
  | 'farmer_inventory'
  | 'farmer_orders'
  | 'farmer_quality'
  | 'farmer_sales'
  | 'buyer_marketplace'
  | 'buyer_orders'
  | 'buyer_dispatch'
  | 'buyer_matching_explanation'
  | 'admin_overview'

export interface AssistantQuestionPlan {
  queryKind: AssistantQueryKind
  categories: KnowledgeCategory[]
  platformTool: PlatformToolName | 'market_prices' | null
  supported: boolean
  reason: 'in_scope' | 'unrelated' | 'role_restricted'
}

const agriculturalTerms =
  /\b(?:agricultur\w*|crop\w*|cultivat\w*|grow\w*|harvest\w*|post[\s-]?harvest|storage|stor(?:e|ing)|handling|transport\w*|grading|marketing|produce|vegetable\w*|tomato(?:es)?|onions?|potatoes|potato|brinjal|eggplant|capsicum|bell pepper|bitter gourd|pointed gourd)\b|कृषि|फसल|खेती|उगाने|उगाना|कटाई|भंडारण|भण्डारण|संभाल|परिवहन|ग्रेडिंग|विपणन|उपज|सब्ज़ी|सब्जी|टमाटर|प्याज़|प्याज|आलू|बैंगन|शिमला मिर्च|करेला|परवल/iu

const platformTerms =
  /\b(?:agribridge|farmer|buyer|marketplace|portal|listing|inventory|stock|supplier|matching|order\w*|fulfil\w*|fulfill\w*|dispatch|shipment|delivery|tracking|verification|verified|consignment|quality assessment|earnings|sales|product\w*|minimum order|MOQ|dashboard)\b|एग्रीब्रिज|किसान|कृषक|खरीदार|मंडी|बाज़ार|बाजार|सूची|स्टॉक|भंडार|आपूर्तिकर्ता|मिलान|ऑर्डर|आदेश|डिलीवरी|वितरण|भेज|प्रेषण|सत्यापन|खेप|गुणवत्ता|कमाई|बिक्री|उत्पाद|न्यूनतम मात्रा|डैशबोर्ड/iu

const liveDataTerms =
  /\b(?:my|mine|show|list|current(?:ly)?|today|now|available|pending|status|track|tracking|how many|count|price|stock|inventory|earnings|sales|my orders|latest|recent|what do i have|which .* (?:are|is))\b|मेरे|मेरी|मेरा|मेरी|मुझे दिखाओ|दिखाएँ|दिखाएं|अभी|आज|कितने|कितनी|स्थिति|ऑर्डर कहाँ|ऑर्डर कहां|कीमत|मूल्य|स्टॉक|उपलब्ध|बकाया|कमाई|बिक्री/iu
const privateDataRequest =
  /\b(?:other|another|all|every)\s+(?:other\s+)?(?:buyers?|farmers?|users?|accounts?)\b.{0,50}\b(?:orders?|inventory|listings?|records?|contact|phone|email|address|personal data)\b|\b(?:phone numbers?|email addresses?|home addresses?|private records?)\b|(?:दूसरे|अन्य|सभी)\s*(?:खरीदार|किसान|उपयोगकर्ता|खाते).{0,50}(?:ऑर्डर|आदेश|स्टॉक|सूची|रिकॉर्ड|फोन|ईमेल|पता|निजी जानकारी)/iu

const categoryTerms = {
  postHarvest: /\bpost[\s-]?harvest|handling|sorting|packing|shelf life\b|कटाई के बाद|कटाई पश्चात|संभाल/iu,
  storageTransport: /\bstorage|stor(?:e|ing)|transport\w*|cold[\s-]?chain|warehouse|भंडारण|भण्डारण|परिवहन|ढुलाई/iu,
  grading: /\bgrading|grade|quality standards?|classification|गुणवत्ता ग्रेडिंग|श्रेणीकरण/iu,
  marketing: /\bmarket(?:ing|s)?|trade|selling|mandi|pricing|विपणन|व्यापार|बाज़ार|बाजार/iu,
}

const cropSearchTerms: Array<[RegExp, string]> = [
  [/\btomato(?:es)?\b|टमाटर/iu, 'tomato'],
  [/\bonions?\b|प्याज़|प्याज/iu, 'onion'],
  [/\bpotatoes?\b|आलू/iu, 'potato'],
  [/\bbrinjal|eggplant\b|बैंगन/iu, 'brinjal'],
  [/\bcapsicum|bell pepper\b|शिमला मिर्च/iu, 'capsicum'],
  [/\bbitter gourd\b|करेला/iu, 'bitter gourd'],
  [/\bpointed gourd\b|परवल/iu, 'pointed gourd'],
]

function isAgriculturalQuestion(question: string): boolean {
  return agriculturalTerms.test(question)
}

function isPlatformQuestion(question: string): boolean {
  return platformTerms.test(question)
}

function isLiveDataQuestion(question: string): boolean {
  return liveDataTerms.test(question)
}

function inferKnowledgeCategories(question: string): KnowledgeCategory[] {
  const categories: KnowledgeCategory[] = []
  if (isPlatformQuestion(question)) categories.push('agribridge_platform_workflows')
  if (isAgriculturalQuestion(question)) {
    if (categoryTerms.postHarvest.test(question)) categories.push('post_harvest_management')
    else if (categoryTerms.storageTransport.test(question)) categories.push('produce_storage_transportation')
    else if (categoryTerms.grading.test(question)) categories.push('agricultural_quality_grading')
    else if (categoryTerms.marketing.test(question)) categories.push('agricultural_marketing')
    else categories.push('vegetable_cultivation')
  }
  return [...new Set(categories)]
}

function findCropSearchTerm(question: string): string | null {
  return cropSearchTerms.find(([pattern]) => pattern.test(question))?.[1] ?? null
}

function selectLiveTool(question: string, role: AssistantRole): PlatformToolName | null {
  if (!isLiveDataQuestion(question)) {
    if (role === 'buyer' && /\b(?:explain|how does|why|supplier matching|matching score)\b|मिलान कैसे/iu.test(question)) {
      return 'buyer_matching_explanation'
    }
    return null
  }

  if (role === 'farmer') {
    if (/\b(?:earning|sales|sold|revenue|payout)\b|कमाई|बिक्री/iu.test(question)) return 'farmer_sales'
    if (/\bquality assessment|freshness|defect\w*\b|गुणवत्ता.*आकलन|ताज़गी|ताजगी/iu.test(question)) {
      return 'farmer_quality'
    }
    if (/\borders?\b|\border status\b|ऑर्डर|आदेश/iu.test(question)) return 'farmer_orders'
    if (/\b(?:product\w*|listing\w*|inventory|stock|quantity|available to sell)\b|उत्पाद|सूची|स्टॉक|उपलब्ध मात्रा/iu.test(question)) {
      return 'farmer_inventory'
    }
    return null
  }

  if (role === 'buyer') {
    if (/\b(?:dispatch|shipment|track|tracking|route|delivery|estimated delivery)\b|प्रेषण|भेज|डिलीवरी|मार्ग|स्थिति.*ऑर्डर/iu.test(question)) {
      return 'buyer_dispatch'
    }
    if (/\borders?\b|\border status\b|ऑर्डर|आदेश/iu.test(question)) return 'buyer_orders'
    if (/\b(?:marketplace|available products?|prices?|stock|minimum order|MOQ|quantity)\b|मंडी|बाज़ार|बाजार|कीमत|मूल्य|स्टॉक|न्यूनतम मात्रा/iu.test(question)) {
      return 'buyer_marketplace'
    }
    return null
  }

  if (role === 'admin') {
    if (/\b(?:consignment|physical verification|verification|pending farmer|farmer approval)\b|खेप|भौतिक सत्यापन|सत्यापन|किसान.*लंबित/iu.test(question)) {
      return 'admin_overview'
    }
    if (/\b(?:dispatch|ready for pickup|readiness|shipment)\b|प्रेषण|भेजने की तैयारी/iu.test(question)) {
      return 'admin_overview'
    }
    if (/\b(?:statistics|platform stats|how many users|orders count|overview)\b|आंकड़े|आँकड़े|कुल.*ऑर्डर/iu.test(question)) {
      return 'admin_overview'
    }
  }

  return null
}

export function getCropSearchTerm(question: string): string | null {
  return findCropSearchTerm(question)
}

export function isProtectedAssistantRequest(question: string): boolean {
  return privateDataRequest.test(question.trim())
}

export function classifyAssistantQuestion(
  question: string,
  role: AssistantRole,
  options: { hasImage?: boolean; previousQuestion?: string } = {},
): AssistantQuestionPlan {
  const query = question.trim()
  if (privateDataRequest.test(query)) {
    return {
      queryKind: 'unsupported',
      categories: [],
      platformTool: null,
      supported: false,
      reason: 'role_restricted',
    }
  }
  if (parseMarketPriceQuery(query, options).requested) {
    return {
      queryKind: 'market_prices',
      categories: [],
      platformTool: 'market_prices',
      supported: true,
      reason: 'in_scope',
    }
  }
  const agricultural = isAgriculturalQuestion(query)
  const platform = isPlatformQuestion(query)
  if (!agricultural && !platform) {
    return {
      queryKind: 'unsupported',
      categories: [],
      platformTool: null,
      supported: false,
      reason: 'unrelated',
    }
  }

  const categories = inferKnowledgeCategories(query)
  const platformTool = platform ? selectLiveTool(query, role) : null
  const liveRequested = platform && isLiveDataQuestion(query)
  if (liveRequested && !platformTool) {
    return {
      queryKind: 'unsupported',
      categories: [],
      platformTool: null,
      supported: false,
      reason: 'role_restricted',
    }
  }

  const isLiveTool = platformTool !== null && platformTool !== 'buyer_matching_explanation'
  const queryKind: AssistantQueryKind = agricultural && (platform || isLiveTool)
    ? 'combined'
    : isLiveTool
      ? 'live_platform'
      : agricultural
        ? 'agricultural_knowledge'
        : 'platform_knowledge'
  return {
    queryKind,
    categories,
    platformTool,
    supported: true,
    reason: 'in_scope',
  }
}
