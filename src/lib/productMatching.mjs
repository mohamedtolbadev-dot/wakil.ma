const PRODUCT_LOOKUP_STOPWORDS = new Set([
  "original", "originale", "الأصلي", "الاصلي",
  "pour", "for", "produit", "product",
])

export function normalizeProductLookupText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[إأآا]/g, "ا")
    .replace(/[ى]/g, "ي")
    .replace(/[ة]/g, "ه")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function getProductLookupTokens(value) {
  return normalizeProductLookupText(value)
    .split(/\s+/)
    .map(token => token.trim())
    .filter(token => token.length >= 3)
    .filter(token => !/^\d+(?:ml|g|kg|l|cm)?$/i.test(token))
    .filter(token => !/^(?:ml|g|kg|l|cm)$/i.test(token))
    .filter(token => !PRODUCT_LOOKUP_STOPWORDS.has(token))
}

export function productLookupScore(product, normalizedText) {
  const name = normalizeProductLookupText(product?.name)
  if (!name || !normalizedText) return 0
  if (normalizedText.includes(name)) return 1000 + name.length
  const tokens = getProductLookupTokens(product?.name)
  if (tokens.length === 0) return 0
  const matched = tokens.filter(token => normalizedText.includes(token))
  if (matched.length >= 2) return matched.length * 100 + matched.join(" ").length
  const only = matched[0]
  if (only && only.length >= 6) return 60 + only.length
  return 0
}

export function findProductsMentionedInText(products, text) {
  if (!Array.isArray(products) || products.length === 0) return []
  const normalizedText = normalizeProductLookupText(text)
  if (!normalizedText) return []
  return products
    .map(product => {
      const score = productLookupScore(product, normalizedText)
      if (score <= 0) return null
      const name = normalizeProductLookupText(product?.name)
      const directIndex = normalizedText.indexOf(name)
      const tokenIndexes = getProductLookupTokens(product?.name)
        .map(token => normalizedText.indexOf(token))
        .filter(index => index >= 0)
      const index = directIndex >= 0 ? directIndex : Math.min(...tokenIndexes)
      return { product, index: Number.isFinite(index) ? index : 9999, score }
    })
    .filter(Boolean)
    .sort((a, b) => a.index - b.index || b.score - a.score)
    .map(item => item.product)
}
