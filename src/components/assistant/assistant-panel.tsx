'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import Image from 'next/image'
import { Bot, ImagePlus, LoaderCircle, MessageCircle, Paperclip, Send, X } from 'lucide-react'
import { z } from 'zod'
import { usePathname } from 'next/navigation'
import { useLanguage } from '@/contexts/LanguageContext'
import type { AssistantCitation, AssistantResponse, AssistantRole, PlatformResultRecord, RoleAwarePlatformQueryResult } from '@/lib/ai/types'
import {
  getPageSuggestions,
  resolveAssistantPageForPath,
} from '@/lib/ai/assistant-page-context'

interface AssistantPanelProps {
  role: Exclude<AssistantRole, 'anonymous'>
}

const maxAssistantImageBytes = 5 * 1024 * 1024
const supportedAssistantImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  imageAttached?: boolean
  status?: AssistantResponse['status']
  citations?: readonly AssistantCitation[]
  platformResult?: RoleAwarePlatformQueryResult
}

const responseSchema = z.object({
  status: z.enum(['answered', 'insufficient_evidence', 'unsupported']),
  queryKind: z.enum(['agricultural_knowledge', 'platform_knowledge', 'live_platform', 'market_prices', 'combined', 'image_interpretation', 'unsupported']),
  answer: z.string().max(4000),
  citations: z.array(z.object({
    evidenceId: z.string(),
    sourceType: z.enum(['knowledge', 'platform', 'page_guidance', 'image_observation']),
    title: z.string(),
    documentIdentifier: z.string().optional(),
    sourceOrganization: z.string().optional(),
    sourceUrl: z.string().nullable().optional(),
    sectionHeading: z.string().nullable().optional(),
    pageNumber: z.number().nullable().optional(),
  }).strict()).max(8),
  platformResult: z.object({
    role: z.enum(['farmer', 'buyer', 'admin']),
    queryKind: z.enum(['agricultural_knowledge', 'platform_knowledge', 'live_platform', 'market_prices', 'combined', 'image_interpretation', 'unsupported']),
    summary: z.string(),
    records: z.array(z.object({
      label: z.string(),
      fields: z.array(z.object({
        name: z.string(),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      }).strict()),
    }).strict()),
    retrievedAt: z.string(),
  }).strict().optional(),
}).strict()

const promptLabels = {
  en: {
    title: 'AgriBridge assistant',
    subtitle: 'Answers from approved guides and your authorized portal data',
    open: 'Open AgriBridge assistant',
    close: 'Close assistant',
    placeholder: 'Ask about AgriBridge or agricultural guidance…',
    send: 'Send message',
    loading: 'Checking approved sources and authorized data…',
    empty: 'Ask a question, or choose a suggestion below.',
    error: 'The assistant could not respond. Please try again.',
    signInError: 'Sign in to use the assistant.',
    pageRoleError: 'This page context is not available for your account role.',
    requestLimitError: 'The assistant request limit was reached. Please try again shortly.',
    timeoutError: 'The assistant took too long to respond. Please try again.',
    insufficient: 'Insufficient approved evidence',
    unsupported: 'Outside assistant scope',
    knowledge: 'Knowledge source',
    live: 'Live platform and government market data',
    pageGuidance: 'AgriBridge page guidance',
    imageObservation: 'AI image observation (not an official assessment)',
    imageAttached: 'Image attached',
    attachImage: 'Attach one image',
    removeImage: 'Remove image',
    imagePrivacy: 'Images are sent to Gemini for AI processing; AgriBridge does not permanently store them.',
    imageInvalid: 'Choose a JPEG, PNG, or WebP image.',
    imageTooLarge: 'Images must be 5 MiB or smaller.',
    imageOnlyPrompt: 'Describe visible details in the uploaded image. State uncertainty clearly; do not make a formal assessment.',
    suggestions: {
      farmer: ['Show my product listings and inventory', 'Show my incoming orders', 'Summarize my quality assessments'],
      buyer: ['Show available marketplace products', 'Show my latest orders', 'How does supplier matching work?'],
      admin: ['Show pending farmer verifications', 'Show pending consignment checks', 'Show dispatch-ready orders'],
    },
  },
  hi: {
    title: 'एग्रीब्रिज सहायक',
    subtitle: 'स्वीकृत गाइड और आपके अधिकृत पोर्टल डेटा से उत्तर',
    open: 'एग्रीब्रिज सहायक खोलें',
    close: 'सहायक बंद करें',
    placeholder: 'एग्रीब्रिज या कृषि जानकारी के बारे में पूछें…',
    send: 'संदेश भेजें',
    loading: 'स्वीकृत स्रोत और अधिकृत डेटा देख रहे हैं…',
    empty: 'प्रश्न पूछें या नीचे दिए सुझाव चुनें।',
    error: 'सहायक उत्तर नहीं दे पाया। कृपया फिर प्रयास करें।',
    signInError: 'सहायक का उपयोग करने के लिए साइन इन करें।',
    pageRoleError: 'यह पेज संदर्भ आपकी खाता भूमिका के लिए उपलब्ध नहीं है।',
    requestLimitError: 'सहायक अनुरोध सीमा पूरी हो गई है। कृपया थोड़ी देर बाद फिर प्रयास करें।',
    timeoutError: 'सहायक के उत्तर में अधिक समय लगा। कृपया फिर प्रयास करें।',
    insufficient: 'पर्याप्त स्वीकृत जानकारी नहीं',
    unsupported: 'सहायक के दायरे से बाहर',
    knowledge: 'ज्ञान स्रोत',
    live: 'लाइव प्लेटफ़ॉर्म और सरकारी मंडी भाव डेटा',
    pageGuidance: 'AgriBridge पेज मार्गदर्शन',
    imageObservation: 'AI चित्र अवलोकन (आधिकारिक आकलन नहीं)',
    imageAttached: 'चित्र संलग्न है',
    attachImage: 'एक चित्र संलग्न करें',
    removeImage: 'चित्र हटाएँ',
    imagePrivacy: 'चित्र AI प्रसंस्करण के लिए Gemini को भेजे जाते हैं; AgriBridge उन्हें स्थायी रूप से संग्रहीत नहीं करता।',
    imageInvalid: 'JPEG, PNG या WebP चित्र चुनें।',
    imageTooLarge: 'चित्र 5 MiB या उससे छोटा होना चाहिए।',
    imageOnlyPrompt: 'अपलोड किए गए चित्र में दिखाई देने वाली जानकारी बताएँ। अनिश्चितता स्पष्ट करें; औपचारिक आकलन न करें।',
    suggestions: {
      farmer: ['मेरी उत्पाद सूची और स्टॉक दिखाएँ', 'मेरे आने वाले ऑर्डर दिखाएँ', 'मेरे गुणवत्ता आकलन का सार बताएँ'],
      buyer: ['उपलब्ध मंडी उत्पाद दिखाएँ', 'मेरे हाल के ऑर्डर दिखाएँ', 'सप्लायर मिलान कैसे काम करता है?'],
      admin: ['लंबित किसान सत्यापन दिखाएँ', 'लंबित खेप जाँच दिखाएँ', 'डिस्पैच के लिए तैयार ऑर्डर दिखाएँ'],
    },
  },
  mr: {
    title: 'AgriBridge सहाय्यक',
    subtitle: 'मान्य मार्गदर्शक आणि तुमच्या अधिकृत पोर्टल डेटावर आधारित उत्तरे',
    open: 'AgriBridge सहाय्यक उघडा',
    close: 'सहाय्यक बंद करा',
    placeholder: 'AgriBridge किंवा कृषी मार्गदर्शनाबद्दल विचारा…',
    send: 'संदेश पाठवा',
    loading: 'मान्य स्रोत आणि अधिकृत डेटा तपासत आहोत…',
    empty: 'प्रश्न विचारा किंवा खालील सूचना निवडा.',
    error: 'सहाय्यकाने उत्तर देता आले नाही. पुन्हा प्रयत्न करा.',
    signInError: 'सहाय्यक वापरण्यासाठी लॉगिन करा.',
    pageRoleError: 'या पृष्ठाचा संदर्भ तुमच्या खाते भूमिकेसाठी उपलब्ध नाही.',
    requestLimitError: 'सहाय्यक अनुरोध मर्यादा पूर्ण झाली. थोड्या वेळाने पुन्हा प्रयत्न करा.',
    timeoutError: 'सहाय्यकाला उत्तर देण्यास जास्त वेळ लागला. पुन्हा प्रयत्न करा.',
    insufficient: 'पुरेसे मान्य पुरावे नाहीत',
    unsupported: 'सहाय्यकाच्या कार्यक्षेत्राबाहेर',
    knowledge: 'ज्ञान स्रोत',
    live: 'लाइव्ह पोर्टल आणि सरकारी बाजारभाव डेटा',
    pageGuidance: 'AgriBridge पृष्ठ मार्गदर्शन',
    imageObservation: 'AI प्रतिमा निरीक्षण (अधिकृत मूल्यांकन नाही)',
    imageAttached: 'प्रतिमा जोडली',
    attachImage: 'एक प्रतिमा जोडा',
    removeImage: 'प्रतिमा काढा',
    imagePrivacy: 'प्रतिमा AI प्रक्रिया करण्यासाठी Gemini ला पाठवल्या जातात; AgriBridge त्या कायमच्या साठवत नाही.',
    imageInvalid: 'JPEG, PNG किंवा WebP प्रतिमा निवडा.',
    imageTooLarge: 'प्रतिमा 5 MiB किंवा त्यापेक्षा लहान असावी.',
    imageOnlyPrompt: 'अपलोड केलेल्या प्रतिमेतील दृश्यमान तपशील सांगा. अनिश्चितता स्पष्ट करा; औपचारिक मूल्यांकन करू नका.',
    suggestions: {
      farmer: ['माझ्या उत्पादनांची यादी आणि साठा दाखवा', 'माझ्या येणाऱ्या ऑर्डर्स दाखवा', 'माझ्या गुणवत्ता मूल्यांकनांचा सारांश द्या'],
      buyer: ['उपलब्ध बाजारातील उत्पादने दाखवा', 'माझ्या ताज्या ऑर्डर्स दाखवा', 'पुरवठादार जुळणी कशी काम करते?'],
      admin: ['प्रलंबित शेतकरी पडताळण्या दाखवा', 'प्रलंबित मालवाहू तपासण्या दाखवा', 'डिस्पॅचसाठी तयार ऑर्डर्स दाखवा'],
    },
  },
} as const

function getRequestErrorMessage(
  status: number,
  hasImage: boolean,
  hasPageContext: boolean,
  language: 'en' | 'hi' | 'mr',
): string {
  const labels = promptLabels[language]
  if (status === 401) return labels.signInError
  if (status === 403 && hasPageContext) return labels.pageRoleError
  if (status === 413 && hasImage) return labels.imageTooLarge
  if (status === 429) return labels.requestLimitError
  if (status === 504) return labels.timeoutError
  if (status === 400 && hasImage) return labels.imageInvalid
  return labels.error
}

function isSafeSourceUrl(value: string | null | undefined): value is string {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function PlatformRecords({ result, language }: { result: RoleAwarePlatformQueryResult; language: 'en' | 'hi' | 'mr' }) {
  const labels = promptLabels[language]
  return (
    <section className="mt-3 rounded-lg border border-emerald-700/20 bg-emerald-50/70 p-3 text-foreground dark:bg-emerald-950/20">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-xs font-bold">{labels.live}</h4>
        <time className="text-[10px] text-muted-foreground" dateTime={result.retrievedAt}>
          {new Date(result.retrievedAt).toLocaleString(language === 'hi' ? 'hi-IN' : language === 'mr' ? 'mr-IN' : 'en-IN')}
        </time>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">{result.summary}</p>
      <div className="space-y-2">
        {result.records.map((item: PlatformResultRecord, index) => (
          <dl key={`${item.label}-${index}`} className="rounded-md border border-border bg-card-bg p-2 text-xs">
            <dt className="mb-1 font-semibold">{item.label}</dt>
            {item.fields.map((field) => (
              <div key={field.name} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                <dd className="text-muted-foreground">{field.name}</dd>
                <dd className="text-right font-medium">{field.value === null ? '—' : String(field.value)}</dd>
              </div>
            ))}
          </dl>
        ))}
      </div>
    </section>
  )
}

function Citations({ citations, language }: { citations: readonly AssistantCitation[]; language: 'en' | 'hi' | 'mr' }) {
  if (!citations.length) return null
  const label = promptLabels[language]
  return (
    <ul className="mt-3 space-y-1.5 border-t border-border pt-2 text-xs">
      {citations.map((citation) => (
        <li key={`${citation.evidenceId}-${citation.sectionHeading ?? ''}`} className="flex gap-2">
          <span aria-hidden="true" className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
          <span>
            {citation.sourceType === 'knowledge' ? label.knowledge
              : citation.sourceType === 'platform' ? label.live
                : citation.sourceType === 'page_guidance' ? label.pageGuidance
                  : label.imageObservation}:{' '}
            <span className="font-medium">{citation.title}</span>
            {citation.sourceOrganization ? ` — ${citation.sourceOrganization}` : ''}
            {citation.sectionHeading ? ` — ${citation.sectionHeading}` : ''}
            {citation.pageNumber ? ` (${language === 'hi' ? 'पृष्ठ' : 'p.'} ${citation.pageNumber})` : ''}
            {citation.documentIdentifier ? ` [${citation.documentIdentifier}]` : ''}
            {isSafeSourceUrl(citation.sourceUrl) && (
              <>
                {' '}
                <a
                  href={citation.sourceUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-emerald-700 underline underline-offset-2 dark:text-emerald-300"
                >
                  {language === 'hi' ? 'स्रोत खोलें' : 'Open source'}
                </a>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function AssistantPanel({ role }: AssistantPanelProps) {
  const { language } = useLanguage()
  const pathname = usePathname()
  const labels = promptLabels[language]
  const pageContext = resolveAssistantPageForPath(role, pathname)
  const pageSuggestions = getPageSuggestions(pageContext, role, language)
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [selectedImage, setSelectedImage] = useState<File | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sending = useRef(false)
  const scrollArea = useRef<HTMLDivElement>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const imagePreviewUrl = useMemo(
    () => selectedImage ? URL.createObjectURL(selectedImage) : '',
    [selectedImage],
  )

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl)
    }
  }, [imagePreviewUrl])

  useEffect(() => {
    if (!open) return
    questionInput.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  useEffect(() => {
    scrollArea.current?.scrollTo({ top: scrollArea.current.scrollHeight })
  }, [messages, loading])

  function selectImage(file: File | undefined) {
    if (!file) return
    setError(null)
    if (!supportedAssistantImageTypes.has(file.type)) {
      setSelectedImage(null)
      if (imageInput.current) imageInput.current.value = ''
      setError(labels.imageInvalid)
      return
    }
    if (file.size === 0 || file.size > maxAssistantImageBytes) {
      setSelectedImage(null)
      if (imageInput.current) imageInput.current.value = ''
      setError(file.size > maxAssistantImageBytes ? labels.imageTooLarge : labels.imageInvalid)
      return
    }
    setSelectedImage(file)
  }

  function removeImage() {
    setSelectedImage(null)
    if (imageInput.current) imageInput.current.value = ''
  }

  function handleQuestionKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey
      || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (loading || sending.current || (!question.trim() && !selectedImage)) return
    event.currentTarget.form?.requestSubmit()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const submittedImage = selectedImage
    const nextQuestion = question.trim() || (submittedImage ? labels.imageOnlyPrompt : '')
    if (!nextQuestion || loading || sending.current) return
    sending.current = true
    setLoading(true)
    setError(null)
    setQuestion('')
    const history = messages.map(({ role: messageRole, content }) => ({
      role: messageRole,
      content,
    }))
    const userMessage: ChatMessage = {
      role: 'user',
      content: nextQuestion,
      imageAttached: Boolean(submittedImage),
    }
    setMessages((current) => [...current, userMessage].slice(-24))

    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 45_000)
    try {
      const requestPageContext = pageContext
        ? { id: pageContext.id, route: pageContext.route }
        : undefined
      let response: Response
      if (submittedImage) {
        const formData = new FormData()
        formData.set('question', nextQuestion)
        formData.set('language', language)
        formData.set('history', JSON.stringify(history))
        if (requestPageContext) formData.set('pageContext', JSON.stringify(requestPageContext))
        formData.set('image', submittedImage, 'assistant-image')
        response = await fetch('/api/assistant', {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        })
      } else {
        response = await fetch('/api/assistant', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: nextQuestion,
            language,
            history,
            ...(requestPageContext ? { pageContext: requestPageContext } : {}),
          }),
          signal: controller.signal,
        })
      }
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(getRequestErrorMessage(
          response.status,
          Boolean(submittedImage),
          Boolean(requestPageContext),
          language,
        ))
      }
      const parsed = responseSchema.safeParse(payload)
      if (!parsed.success) throw new Error(labels.error)
      const result: AssistantResponse = parsed.data
      if (submittedImage) removeImage()
      const assistantMessage: ChatMessage = {
        role: 'assistant',
        content: result.answer,
        status: result.status,
        citations: result.citations,
        platformResult: result.platformResult,
      }
      setMessages((current) => [...current, assistantMessage].slice(-24))
    } catch (requestError) {
      setError(requestError instanceof Error && requestError.name === 'AbortError'
        ? labels.timeoutError
        : requestError instanceof Error ? requestError.message : labels.error)
    } finally {
      window.clearTimeout(timeout)
      sending.current = false
      setLoading(false)
    }
  }

  const suggestions = [...pageSuggestions, ...labels.suggestions[role]].slice(0, 4)
  return (
    <>
      {open && (
        <section
          id="agribridge-assistant-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby="agribridge-assistant-title"
          className="fixed bottom-20 right-4 z-[70] flex h-[min(78dvh,44rem)] max-h-[calc(100dvh-6rem)] w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-card-bg text-foreground shadow-2xl sm:right-6 sm:w-[min(27rem,calc(100vw-3rem))]"
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-forest-950 px-4 py-3 text-white dark:bg-forest-900">
            <div className="flex items-start gap-2.5">
              <Bot aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
              <div>
                <h2 id="agribridge-assistant-title" className="text-sm font-bold">{labels.title}</h2>
                <p className="mt-1 text-[11px] leading-4 text-emerald-100/80">{labels.subtitle}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md p-1.5 text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
              aria-label={labels.close}
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div ref={scrollArea} aria-live="polite" className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
            {messages.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                {labels.empty}
              </div>
            )}
            {messages.map((message, index) => (
              <article
                key={`${message.role}-${index}`}
                className={`max-w-[95%] rounded-lg px-3 py-2.5 text-sm ${
                  message.role === 'user'
                    ? 'ml-auto bg-forest-900 text-white'
                    : 'mr-auto border border-border bg-background text-foreground'
                }`}
              >
                {message.status === 'insufficient_evidence' && (
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                    {labels.insufficient}
                  </p>
                )}
                {message.status === 'unsupported' && (
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {labels.unsupported}
                  </p>
                )}
                <p className="whitespace-pre-wrap break-words leading-6">{message.content}</p>
                {message.imageAttached && (
                  <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-black/10 px-2 py-1 text-[10px] dark:bg-white/10">
                    <ImagePlus aria-hidden="true" className="h-3 w-3" />
                    {labels.imageAttached}
                  </p>
                )}
                {message.role === 'assistant' && message.platformResult && (
                  <PlatformRecords result={message.platformResult} language={language} />
                )}
                {message.role === 'assistant' && message.citations && (
                  <Citations citations={message.citations} language={language} />
                )}
              </article>
            ))}
            {loading && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                {labels.loading}
              </div>
            )}
            {messages.length === 0 && (
              <div className="flex flex-wrap gap-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setQuestion(suggestion)}
                    className="rounded-full border border-border px-3 py-1.5 text-left text-xs text-foreground hover:border-emerald-700/40 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && <p className="shrink-0 px-3 pb-2 text-xs text-red-700 dark:text-red-300" role="alert">{error}</p>}
          {selectedImage && (
            <div className="mx-3 mb-2 shrink-0 rounded-lg border border-border bg-background p-2">
              <div className="flex items-center gap-2">
                {imagePreviewUrl && (
                  <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-md bg-surface-elevated">
                    <Image
                      src={imagePreviewUrl}
                      alt={labels.imageAttached}
                      fill
                      unoptimized
                      sizes="56px"
                      className="object-cover"
                    />
                  </div>
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {labels.imageAttached} · {Math.ceil(selectedImage.size / 1024)} KiB
                </span>
                <button
                  type="button"
                  onClick={removeImage}
                  disabled={loading}
                  aria-label={labels.removeImage}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-surface-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700 disabled:opacity-50"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground" role="note">
                {labels.imagePrivacy}
              </p>
            </div>
          )}
          <form onSubmit={submit} className="flex shrink-0 items-end gap-2 border-t border-border p-3">
            <input
              ref={imageInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              aria-label={labels.attachImage}
              disabled={loading}
              onChange={(event) => selectImage(event.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => imageInput.current?.click()}
              disabled={loading}
              aria-label={labels.attachImage}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-foreground hover:bg-surface-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50"
            >
              <Paperclip aria-hidden="true" className="h-4 w-4" />
            </button>
            <label className="sr-only" htmlFor="agribridge-assistant-question">{labels.placeholder}</label>
            <textarea
              ref={questionInput}
              id="agribridge-assistant-question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={handleQuestionKeyDown}
              placeholder={labels.placeholder}
              maxLength={1600}
              rows={2}
              disabled={loading}
              className="max-h-28 min-h-11 min-w-0 flex-1 resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={loading || (!question.trim() && !selectedImage)}
              aria-label={labels.send}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-forest-900 text-white hover:bg-forest-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send aria-hidden="true" className="h-4 w-4" />
            </button>
          </form>
        </section>
      )}
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={open ? labels.close : labels.open}
        aria-controls="agribridge-assistant-panel"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="fixed bottom-4 right-4 z-[70] inline-flex h-14 w-14 items-center justify-center rounded-full bg-forest-900 text-white shadow-lg transition hover:-translate-y-0.5 hover:bg-forest-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 sm:right-6"
      >
        {open ? <X aria-hidden="true" className="h-5 w-5" /> : <MessageCircle aria-hidden="true" className="h-5 w-5" />}
      </button>
    </>
  )
}
