import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { decryptSecret, encryptSecretRequired } from "@/lib/secretCrypto"
import {
  exchangeGoogleAuthorizationCode,
  getGoogleAccountEmail,
  getGoogleSheetsOAuthConfig,
  hashOAuthState,
} from "@/lib/googleSheets"

function settingsRedirect(request, result) {
  let origin = new URL(request.url).origin
  try {
    origin = new URL(process.env.GOOGLE_SHEETS_REDIRECT_URI).origin
  } catch {
    // Keep the callback request origin when no valid redirect URI is configured.
  }
  const destination = new URL("/dashboard/settings", origin)
  destination.searchParams.set("tab", "google-sheets")
  destination.searchParams.set("googleSheets", result)
  return NextResponse.redirect(destination)
}

export async function GET(request) {
  const url = new URL(request.url)
  const state = url.searchParams.get("state")
  const code = url.searchParams.get("code")
  const providerError = url.searchParams.get("error")

  if (!state || providerError) return settingsRedirect(request, "oauth-error")

  try {
    getGoogleSheetsOAuthConfig()
    const stateRecord = await prisma.googleSheetsOAuthState.findUnique({
      where: { stateHash: hashOAuthState(state) },
    })
    if (!stateRecord || stateRecord.expiresAt <= new Date()) {
      return settingsRedirect(request, "state-expired")
    }

    const consumed = await prisma.googleSheetsOAuthState.deleteMany({
      where: {
        id: stateRecord.id,
        expiresAt: { gt: new Date() },
      },
    })
    if (consumed.count !== 1) return settingsRedirect(request, "state-expired")
    if (!code) return settingsRedirect(request, "oauth-error")

    const codeVerifier = decryptSecret(stateRecord.codeVerifierEncrypted)
    if (!codeVerifier) return settingsRedirect(request, "security-config-error")

    const tokenData = await exchangeGoogleAuthorizationCode({ code, codeVerifier })
    const googleEmail = await getGoogleAccountEmail(tokenData.access_token)
    if (!googleEmail) return settingsRedirect(request, "oauth-error")
    const existingAccount = await prisma.googleSheetsAccount.findUnique({
      where: { userId: stateRecord.userId },
    })
    if (existingAccount?.googleEmail && googleEmail && existingAccount.googleEmail !== googleEmail) {
      await prisma.googleSheetsIntegration.updateMany({
        where: { userId: stateRecord.userId },
        data: {
          isEnabled: false,
          syncState: "IDLE",
          nextSyncAt: null,
          syncLockUntil: null,
        },
      })
    }

    let refreshToken = tokenData.refresh_token
    if (!refreshToken && existingAccount?.googleEmail === googleEmail) {
      refreshToken = decryptSecret(existingAccount.refreshTokenEncrypted)
    }
    if (!refreshToken) return settingsRedirect(request, "refresh-token-missing")

    const accessTokenExpiresAt = new Date(
      Date.now() + Math.max(60, Number(tokenData.expires_in) || 3600) * 1000
    )
    await prisma.googleSheetsAccount.upsert({
      where: { userId: stateRecord.userId },
      create: {
        userId: stateRecord.userId,
        googleEmail,
        refreshTokenEncrypted: encryptSecretRequired(refreshToken),
        accessTokenEncrypted: encryptSecretRequired(tokenData.access_token),
        accessTokenExpiresAt,
        connectedAt: new Date(),
      },
      update: {
        googleEmail,
        refreshTokenEncrypted: encryptSecretRequired(refreshToken),
        accessTokenEncrypted: encryptSecretRequired(tokenData.access_token),
        accessTokenExpiresAt,
        connectedAt: new Date(),
      },
    })

    return settingsRedirect(request, "connected")
  } catch (error) {
    if (error?.message === "Secret encryption is not configured") {
      return settingsRedirect(request, "security-config-error")
    }
    console.error("Google Sheets OAuth callback failed:", error?.message || error)
    return settingsRedirect(request, "oauth-error")
  }
}
