import { prisma } from "@/lib/prisma"
import { getUserFromRequest } from "@/lib/auth"
import { decryptSecret, encryptSecretRequired } from "@/lib/secretCrypto"
import { DEFAULT_OPENAI_MODEL, isSupportedOpenAIModel } from "@/lib/openaiModels"
import { successResponse, errorResponse, unauthorizedResponse } from "@/lib/response"

async function getAgentOpenAISettings(userId) {
  return prisma.agent.findUnique({
    where: { userId },
    select: { openaiApiKey: true, openaiModel: true },
  })
}

async function validateOpenAIKeyAndModel(apiKey, model) {
  if (!apiKey) {
    return { valid: false, message: "أدخل OpenAI API Key أولاً", status: 400 }
  }
  if (apiKey.length > 1024 || /\s/.test(apiKey)) {
    return { valid: false, message: "OpenAI API Key غير صالح", status: 400 }
  }
  if (!isSupportedOpenAIModel(model)) {
    return { valid: false, message: "الموديل المختار غير مدعوم", status: 400 }
  }

  try {
    const response = await fetch(
      `https://api.openai.com/v1/models/${encodeURIComponent(model)}`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000),
      }
    )

    if (response.ok) return { valid: true }
    if (response.status === 401) {
      return { valid: false, message: "OpenAI API Key غير صالح", status: 400 }
    }
    if (response.status === 403 || response.status === 404) {
      return { valid: false, message: "المفتاح غير مخول لاستعمال هذا الموديل", status: 400 }
    }

    return { valid: false, message: "تعذر التحقق من إعدادات OpenAI حالياً", status: 502 }
  } catch {
    return { valid: false, message: "تعذر الاتصال بـ OpenAI. حاول مرة أخرى", status: 502 }
  }
}

export async function GET(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const settings = await getAgentOpenAISettings(user.id)
    if (!settings) return errorResponse("Agent غير موجود", 404)

    return successResponse({
      hasApiKey: Boolean(settings.openaiApiKey),
      model: settings.openaiModel || DEFAULT_OPENAI_MODEL,
    })
  } catch (error) {
    console.error("GET OpenAI settings error:", error?.message || error)
    return errorResponse("تعذر جلب إعدادات OpenAI", 500)
  }
}

export async function POST(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const body = await request.json()
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse("إعدادات OpenAI غير صالحة", 400)
    }
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      return errorResponse("OpenAI API Key غير صالح", 400)
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      return errorResponse("الموديل المختار غير مدعوم", 400)
    }
    const settings = await getAgentOpenAISettings(user.id)
    if (!settings) return errorResponse("Agent غير موجود", 404)

    const apiKey = typeof body.apiKey === "string" && body.apiKey.trim()
      ? body.apiKey.trim()
      : decryptSecret(settings.openaiApiKey)
    const model = body.model === undefined
      ? settings.openaiModel || DEFAULT_OPENAI_MODEL
      : body.model
    const result = await validateOpenAIKeyAndModel(apiKey, model)

    if (!result.valid) {
      return errorResponse(result.message, result.status)
    }

    return successResponse({ connected: true, model })
  } catch (error) {
    console.error("POST OpenAI connection test error:", error?.message || error)
    return errorResponse("تعذر اختبار اتصال OpenAI", 500)
  }
}

export async function PUT(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const body = await request.json()
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse("إعدادات OpenAI غير صالحة", 400)
    }
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      return errorResponse("OpenAI API Key غير صالح", 400)
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      return errorResponse("الموديل المختار غير مدعوم", 400)
    }
    const settings = await getAgentOpenAISettings(user.id)
    if (!settings) return errorResponse("Agent غير موجود", 404)

    const suppliedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : ""
    if (suppliedKey.startsWith("enc:v1:")) {
      return errorResponse("OpenAI API Key غير صالح", 400)
    }
    const apiKey = suppliedKey || decryptSecret(settings.openaiApiKey)
    const model = body.model === undefined
      ? settings.openaiModel || DEFAULT_OPENAI_MODEL
      : body.model
    const encryptedKey = suppliedKey ? encryptSecretRequired(suppliedKey) : undefined
    const result = await validateOpenAIKeyAndModel(apiKey, model)

    if (!result.valid) {
      return errorResponse(result.message, result.status)
    }

    await prisma.agent.update({
      where: { userId: user.id },
      data: {
        ...(encryptedKey !== undefined && { openaiApiKey: encryptedKey }),
        openaiModel: model,
      },
    })

    return successResponse({ hasApiKey: true, model })
  } catch (error) {
    if (error?.message === "Secret encryption is not configured") {
      return errorResponse("إعداد تشفير الأسرار غير متوفر على الخادم", 500)
    }
    console.error("PUT OpenAI settings error:", error?.message || error)
    return errorResponse("تعذر حفظ إعدادات OpenAI", 500)
  }
}
