import { findProductsMentionedInText, normalizeProductLookupText } from "./productMatching.mjs"

const ACCEPTANCE_WORDS = new Set([
  "safi", "ok", "okay", "oui", "yes", "yep", "sure", "ah", "aah", "aked", "akked", "akid",
  "wa5a", "wakha", "s7i7", "mzyan", "mzyana", "d", "accord", "je", "veux", "prends", "prend",
  "want", "would", "like", "i", "take", "un", "une", "one", "two", "wa7d", "wahed", "wahd",
  "wa7da", "wa7ed", "bghit", "bgit", "bghiti", "nbghi", "nbi",
  "3tini", "صافي", "واخا", "ايه", "اه", "نعم",
  "تمام", "مزيان", "مزيانه", "بغيت", "باغي", "نبغي", "اريد", "نريد", "خود", "خذي", "عطيني",
  "واحد", "وحدة", "واحدة", "وحد", "وحده", "قطعة", "قطعه", "حبة", "حبه", "غير", "من", "فضلك",
  "please", "qty", "quantity", "quantite", "pièce", "piece", "pieces", "pcs", "واحده",
])
const PURCHASE_SIGNAL_WORDS = new Set([
  "safi", "ok", "okay", "oui", "yes", "yep", "sure", "aked", "akked", "akid", "wa5a", "wakha",
  "bghit", "bgit", "bghiti", "nbghi", "nbi", "بغيت", "باغي", "نبغي", "اريد", "نريد", "want", "veux",
  "prends", "take", "one", "two", "واحد", "وحدة", "واحدة", "واحده", "وحده", "عطيني", "خود", "خذي",
  "واحد", "وحدة", "واحدة", "واحده", "وحده",
])

const ALTERNATIVE_OFFER_RE =
  /(?:cheaper|less\s+expensive|lower\s+(?:price|cost)|alternative|instead|option\s+moins|moins\s+cher(?:e)?|plus\s+abordable|أرخص|ارخص|أقل\s+(?:ثمن|سعر)|ثمن\s+أقل|سعر\s+أقل|بديل|بدلا|بدلاً|خيار\s+أرخص|خيار\s+آخر)/i
const PRODUCT_SELECTION_PROMPT_RE =
  /(?:شحال|بغيتي|بغيت|نأكد|نطلب|نزيد|how\s+many|how\s+much|want|order|combien|tu\s+veux|vous\s+voulez|commander|souhaites|acheter)/i

export function isAmbiguousPurchaseReply(messageText) {
  const tokens = normalizeProductLookupText(messageText).split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return false
  const hasPurchaseIntent = tokens.some(token =>
    PURCHASE_SIGNAL_WORDS.has(token) || /^\d{1,2}$/.test(token)
  )
  return hasPurchaseIntent && tokens.every(token =>
    ACCEPTANCE_WORDS.has(token) || /^\d{1,2}$/.test(token)
  )
}

function getOrdinalChoice(messageText) {
  const text = normalizeProductLookupText(messageText)
    .replace(/^(?:bghit|bgit|want|i choose|choose|بغيت|باغي|نختار|اختار)\s+/, "")
    .trim()
  if (/^(?:(?:option|choice)\s*(?:one|1)|(?:الخيار\s*)?(?:الاول|الاولى|l?awal|first|premier|premiere)(?:\s+(?:واحد|one))?)$/.test(text)) {
    return 0
  }
  if (/^(?:(?:option|choice)\s*(?:two|2)|(?:الخيار\s*)?(?:الثاني|الثانيه|tani|second|deuxieme|deuxieme)(?:\s+(?:واحد|one))?)$/.test(text)) {
    return 1
  }
  return null
}

function findPreviouslyChosenProduct(products, messages, latestAgentIndex) {
  for (let index = latestAgentIndex - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role !== "USER") continue
    const mentioned = findProductsMentionedInText(products, message.content)
    if (mentioned.length === 1) return mentioned[0]
    if (mentioned.length > 1) return null
  }

  const latestUserIndex = messages.findLastIndex(
    (message, index) => index < latestAgentIndex && message?.role === "USER"
  )
  for (let index = latestUserIndex - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role !== "AGENT" || !PRODUCT_SELECTION_PROMPT_RE.test(message.content || "")) continue
    const mentioned = findProductsMentionedInText(products, message.content)
    if (mentioned.length === 1) return mentioned[0]
  }
  return null
}

function resolvePendingChoice(products, pendingChoice) {
  if (!pendingChoice || typeof pendingChoice !== "object") return null
  const previousProduct = products.find(product => product?.id === pendingChoice.previousProductId)
  const proposedProduct = products.find(product => product?.id === pendingChoice.proposedProductId)
  if (!previousProduct || !proposedProduct || previousProduct.id === proposedProduct.id) return null
  return { previousProduct, proposedProduct }
}

export function getProductChoiceDecision({
  products = [],
  priorMessages = [],
  messageText = "",
  pendingChoice = null,
  hasPendingOrderSummary = false,
} = {}) {
  const activeProducts = Array.isArray(products)
    ? products.filter(product => product?.id && product?.name && product.isActive !== false)
    : []
  if (hasPendingOrderSummary) return null

  const pending = resolvePendingChoice(activeProducts, pendingChoice)
  if (pending) {
    const mentioned = findProductsMentionedInText(activeProducts, messageText)
    const selectedMention = mentioned.filter(product =>
      product.id === pending.previousProduct.id || product.id === pending.proposedProduct.id
    )
    if (mentioned.length === 1 && selectedMention.length === 1) {
      return { type: "resolved", selectedProduct: selectedMention[0] }
    }
    if (selectedMention.length > 0) {
      return { type: "clarify", ...pending }
    }

    const ordinal = getOrdinalChoice(messageText)
    if (ordinal !== null) {
      return {
        type: "resolved",
        selectedProduct: [pending.proposedProduct, pending.previousProduct][ordinal],
      }
    }
    if (mentioned.length === 1) return { type: "clear" }
    if (/7ta\s+chi|mabghich|ma3jbni|la\s+choukran|ما\s*باغيش|ما\s*عجبنيش|لا\s*شكرا|لا\s*شكراً|طلبية\s+جديدة|new\s+order|another\s+product/i.test(messageText)) {
      return { type: "clear" }
    }
    return { type: "clarify", ...pending }
  }
  if (pendingChoice && typeof pendingChoice === "object") {
    return findProductsMentionedInText(activeProducts, messageText).length === 1
      ? { type: "clear" }
      : { type: "ask_product" }
  }

  if (findProductsMentionedInText(activeProducts, messageText).length > 0) return null
  if (!isAmbiguousPurchaseReply(messageText)) return null

  const messages = Array.isArray(priorMessages) ? priorMessages : []
  const latestAgentIndex = messages.findLastIndex(
    message => message?.role === "AGENT" && message?.content
  )
  if (latestAgentIndex < 0) return null

  const latestAgentText = String(messages[latestAgentIndex].content || "")
  if (!ALTERNATIVE_OFFER_RE.test(latestAgentText)) return null
  const previousProduct = findPreviouslyChosenProduct(activeProducts, messages, latestAgentIndex)
  if (!previousProduct) return null

  const proposedProducts = findProductsMentionedInText(activeProducts, latestAgentText)
    .filter(product => product.id !== previousProduct.id)
  if (proposedProducts.length !== 1) return null

  return {
    type: "clarify",
    previousProduct,
    proposedProduct: proposedProducts[0],
  }
}

function getCurrentPrice(product) {
  if (product?.price == null || product.price === "") return null
  const regularPrice = Number(product.price)
  if (!Number.isFinite(regularPrice) || regularPrice < 0) return null
  const salePrice = product.salePrice == null || product.salePrice === ""
    ? null
    : Number(product.salePrice)
  return Number.isFinite(salePrice) && salePrice >= 0 && salePrice < regularPrice
    ? salePrice
    : regularPrice
}

function formatChoiceProduct(product, currencyLabel, replyMode) {
  const name = String(product?.name || "").replace(/\s+/g, " ").trim().slice(0, 120)
  const price = getCurrentPrice(product)
  if (!name) return ""
  if (price == null) return name
  return replyMode === "french"
    ? `${name} à ${price} ${currencyLabel}`
    : `${name} بـ${price} ${currencyLabel}`
}

export function buildProductChoiceClarification({
  previousProduct,
  proposedProduct,
  replyMode = "darija_arabic",
  currencyLabel = "درهم",
} = {}) {
  if (!previousProduct || !proposedProduct) {
    if (replyMode === "french") {
      return "Quel produit veux-tu choisir parmi ceux qui sont disponibles ?"
    }
    if (replyMode === "arabic") {
      return "ما المنتج الذي تريده من المنتجات المتوفرة؟"
    }
    return "شنو هو المنتج اللي بغيتي من المنتجات المتوفرة؟"
  }
  const proposed = formatChoiceProduct(proposedProduct, currencyLabel, replyMode)
  const previous = formatChoiceProduct(previousProduct, currencyLabel, replyMode)
  if (!proposed || !previous) return ""
  if (replyMode === "french") {
    return `Tu préfères ${proposed} ou ${previous} ?`
  }
  if (replyMode === "arabic") {
    return `هل تقصد ${proposed} أم ${previous}؟`
  }
  return `باش نأكد اختيارك: ${proposed} ولا ${previous}؟`
}

export function getPendingProductChoice(decision) {
  if (decision?.type !== "clarify") return null
  return {
    previousProductId: decision.previousProduct.id,
    proposedProductId: decision.proposedProduct.id,
  }
}
