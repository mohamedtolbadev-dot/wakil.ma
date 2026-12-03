import { createHash, randomBytes } from "crypto"
import { getUserFromRequest } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { encryptSecretRequired } from "@/lib/secretCrypto"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"
import { getGoogleSheetsOAuthConfig, GOOGLE_SHEETS_SCOPES, hashOAuthState } from "@/lib/googleSheets"

export async function POST(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const { clientId, redirectUri } = getGoogleSheetsOAuthConfig()
    const state = randomBytes(32).toString("base64url")
    const codeVerifier = randomBytes(48).toString("base64url")
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url")
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000)

    await prisma.googleSheetsOAuthState.deleteMany({
      where: { userId: user.id, expiresAt: { lt: new Date() } },
    })
    await prisma.googleSheetsOAuthState.create({
      data: {
        userId: user.id,
        stateHash: hashOAuthState(state),
        codeVerifierEncrypted: encryptSecretRequired(codeVerifier),
        expiresAt,
      },
    })

    const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth")
    authorizationUrl.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_SHEETS_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString()

    return successResponse({ authorizationUrl: authorizationUrl.toString() })
  } catch (error) {
    if (error?.message === "Google Sheets OAuth is not configured") {
      return errorResponse("إعداد OAuth ديال Google Sheets ناقص في الخادم", 503)
    }
    if (error?.message === "Secret encryption is not configured") {
      return errorResponse("إعداد تشفير الأسرار غير متوفر على الخادم", 503)
    }
    console.error("Google Sheets OAuth start failed:", error?.message || error)
    return errorResponse("تعذر بدء ربط Google Sheets", 500)
  }
}
