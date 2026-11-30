import assert from "node:assert/strict"
import test from "node:test"
import {
  buildProductChoiceClarification,
  getPendingProductChoice,
  getProductChoiceDecision,
} from "../src/lib/aiProductChoice.mjs"

const products = [
  { id: "samsung", name: "Samsung Pack", price: 199, isActive: true },
  { id: "iphone", name: "iPhone Pack", price: 149, salePrice: 129, isActive: true },
]

const priceAlternativeHistory = [
  { role: "USER", content: "I want Samsung Pack" },
  { role: "AGENT", content: "Samsung Pack fits you. How many do you want?" },
  { role: "USER", content: "I found another seller with a cheaper price" },
  { role: "AGENT", content: "Samsung Pack has these features. If you want cheaper, we have iPhone Pack." },
]

test("clarifies ambiguous quantity after a different cheaper product was offered", () => {
  const decision = getProductChoiceDecision({
    products,
    priorMessages: priceAlternativeHistory,
    messageText: "Safi bghit 1",
  })

  assert.equal(decision?.type, "clarify")
  assert.equal("selectedProduct" in decision, false)
  assert.equal(decision.previousProduct.id, "samsung")
  assert.equal(decision.proposedProduct.id, "iphone")

  const reply = buildProductChoiceClarification({
    previousProduct: decision.previousProduct,
    proposedProduct: decision.proposedProduct,
    currencyLabel: "درهم",
  })
  assert.match(reply, /iPhone Pack بـ129 درهم/)
  assert.match(reply, /Samsung Pack بـ199 درهم/)
})

test("recognizes the Arabic/Darija flow when the previous agent turn selected the anchor product", () => {
  const darijaProducts = [
    { id: "samsung", name: "باك Samsung", price: 199, isActive: true },
    { id: "iphone", name: "باك iPhone", price: 149, isActive: true },
  ]
  const history = [
    { role: "USER", content: "بش تنصحني" },
    { role: "AGENT", content: "إلا كنتي كتستعمل Samsung، باك Samsung مناسب ليك." },
    { role: "USER", content: "انا عندي سمسونغ" },
    { role: "AGENT", content: "إيوا باك Samsung غادي يكون مناسب ليك. شحال من واحد بغيتي؟" },
    { role: "USER", content: "ولكن لقيت وحد اخر كيبع بتمن رخيص" },
    { role: "AGENT", content: "إلا بغيتي شي حاجة أرخص، عندنا باك iPhone بـ149." },
  ]
  const decision = getProductChoiceDecision({
    products: darijaProducts,
    priorMessages: history,
    messageText: "صافي بغيت 1",
  })

  assert.equal(decision?.type, "clarify")
  assert.equal(decision.previousProduct.id, "samsung")
  assert.equal(decision.proposedProduct.id, "iphone")
})

test("does not clarify when the customer names a product", () => {
  const decision = getProductChoiceDecision({
    products,
    priorMessages: priceAlternativeHistory,
    messageText: "I want iPhone Pack",
  })

  assert.equal(decision, null)
})

test("does not clarify when there is no prior customer product choice", () => {
  const decision = getProductChoiceDecision({
    products,
    priorMessages: [
      { role: "USER", content: "I found a cheaper seller" },
      { role: "AGENT", content: "If you want cheaper, we have iPhone Pack." },
    ],
    messageText: "I want 1",
  })

  assert.equal(decision, null)
})

test("does not clarify for a general question or when the latest reply offers no alternative", () => {
  const generalQuestion = getProductChoiceDecision({
    products,
    priorMessages: priceAlternativeHistory,
    messageText: "Do you deliver to Fez?",
  })
  const noAlternative = getProductChoiceDecision({
    products,
    priorMessages: [
      { role: "USER", content: "I want Samsung Pack" },
      { role: "AGENT", content: "Samsung Pack is a good fit. How many do you want?" },
    ],
    messageText: "I want 1",
  })

  assert.equal(generalQuestion, null)
  assert.equal(noAlternative, null)
})

test("reuses a pending choice and resolves explicit names or ordinal choices", () => {
  const pendingChoice = getPendingProductChoice({
    type: "clarify",
    previousProduct: products[0],
    proposedProduct: products[1],
  })
  const explicit = getProductChoiceDecision({
    products,
    messageText: "Samsung Pack",
    pendingChoice,
  })
  const ordinal = getProductChoiceDecision({
    products,
    messageText: "الخيار الأول",
    pendingChoice,
  })
  const comparison = getProductChoiceDecision({
    products,
    messageText: "Which is cheaper, Samsung Pack or iPhone Pack?",
    pendingChoice,
  })
  const fieldOnlyReply = getProductChoiceDecision({
    products,
    messageText: "Fes",
    pendingChoice,
  })

  assert.equal(explicit.selectedProduct.id, "samsung")
  assert.equal(ordinal.selectedProduct.id, "iphone")
  assert.equal(comparison?.type, "clarify")
  assert.equal(fieldOnlyReply?.type, "clarify")
})

test("uses only the supplied tenant's active products for choices and prices", () => {
  const tenantBProducts = [
    { id: "b-1", name: "Coffee Grinder", price: 300, isActive: true },
    { id: "b-2", name: "Tea Kettle", price: 250, isActive: true },
  ]
  const tenantBHistory = [
    { role: "USER", content: "I want Coffee Grinder" },
    { role: "AGENT", content: "Coffee Grinder works well. How many do you want?" },
    { role: "USER", content: "I found a cheaper seller" },
    { role: "AGENT", content: "If you want cheaper, we have Tea Kettle." },
  ]
  const decision = getProductChoiceDecision({
    products: tenantBProducts,
    priorMessages: tenantBHistory,
    messageText: "I want 1",
  })
  const reply = buildProductChoiceClarification({
    previousProduct: decision.previousProduct,
    proposedProduct: decision.proposedProduct,
    currencyLabel: "DH",
    replyMode: "french",
  })

  assert.equal(decision?.type, "clarify")
  assert.match(reply, /Tea Kettle à 250 DH/)
  assert.match(reply, /Coffee Grinder à 300 DH/)
  assert.doesNotMatch(reply, /Samsung|iPhone|129/)

  const staleTenantAChoice = getProductChoiceDecision({
    products: tenantBProducts,
    messageText: "I want 1",
    pendingChoice: { previousProductId: "samsung", proposedProductId: "iphone" },
  })
  const staleChoiceReply = buildProductChoiceClarification({
    replyMode: "darija_arabic",
  })
  assert.equal(staleTenantAChoice?.type, "ask_product")
  assert.doesNotMatch(staleChoiceReply, /Samsung|iPhone|129/)
})
