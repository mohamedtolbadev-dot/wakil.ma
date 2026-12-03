import { createHash } from "crypto"
import { prisma } from "@/lib/prisma"
import { decryptSecret, encryptSecretRequired } from "@/lib/secretCrypto"

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
const GOOGLE_API_BASE_URL = "https://www.googleapis.com"

export const GOOGLE_SHEETS_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/spreadsheets",
]

export class GoogleSheetsApiError extends Error {
  constructor(message, { status = 502, reason = "GOOGLE_API_ERROR" } = {}) {
    super(message)
    this.name = "GoogleSheetsApiError"
    this.status = status
    this.reason = reason
  }
}

export function getGoogleSheetsOAuthConfig() {
  const clientId = process.env.GOOGLE_SHEETS_CLIENT_ID
  const clientSecret = process.env.GOOGLE_SHEETS_CLIENT_SECRET
  const redirectUri = process.env.GOOGLE_SHEETS_REDIRECT_URI

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error("Google Sheets OAuth is not configured")
  }

  return { clientId, clientSecret, redirectUri }
}

export function hashOAuthState(state) {
  return createHash("sha256").update(String(state)).digest("hex")
}

function parseTokenResponse(payload, status) {
  if (status < 200 || status >= 300 || !payload?.access_token) {
    throw new GoogleSheetsApiError("Google OAuth request failed", {
      status: 502,
      reason: payload?.error || "GOOGLE_OAUTH_ERROR",
    })
  }
  return payload
}

export async function exchangeGoogleAuthorizationCode({ code, codeVerifier }) {
  const { clientId, clientSecret, redirectUri } = getGoogleSheetsOAuthConfig()
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      code_verifier: codeVerifier,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(15000),
  })
  const payload = await response.json().catch(() => null)
  return parseTokenResponse(payload, response.status)
}

export async function refreshGoogleAccessToken(refreshToken) {
  const { clientId, clientSecret } = getGoogleSheetsOAuthConfig()
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15000),
  })
  const payload = await response.json().catch(() => null)
  return parseTokenResponse(payload, response.status)
}

export async function getGoogleAccountForUser(userId) {
  const account = await prisma.googleSheetsAccount.findUnique({
    where: { userId },
  })
  if (!account?.refreshTokenEncrypted) {
    throw new GoogleSheetsApiError("Connect a Google account first", {
      status: 409,
      reason: "GOOGLE_ACCOUNT_NOT_CONNECTED",
    })
  }
  return account
}

export async function getGoogleAccessToken(userId, account = null) {
  const googleAccount = account || await getGoogleAccountForUser(userId)
  if (googleAccount.userId !== userId) {
    throw new GoogleSheetsApiError("Google account not found", {
      status: 404,
      reason: "GOOGLE_ACCOUNT_NOT_FOUND",
    })
  }

  const now = Date.now()
  if (googleAccount.accessTokenEncrypted &&
      googleAccount.accessTokenExpiresAt?.getTime() > now + 60_000) {
    const accessToken = decryptSecret(googleAccount.accessTokenEncrypted)
    if (accessToken) return accessToken
  }

  const refreshToken = decryptSecret(googleAccount.refreshTokenEncrypted)
  if (!refreshToken) {
    throw new GoogleSheetsApiError("Google account needs to be reconnected", {
      status: 409,
      reason: "GOOGLE_REAUTH_REQUIRED",
    })
  }

  const tokenData = await refreshGoogleAccessToken(refreshToken)
  const accessTokenExpiresAt = new Date(now + Math.max(60, Number(tokenData.expires_in) || 3600) * 1000)
  await prisma.googleSheetsAccount.update({
    where: { id: googleAccount.id },
    data: {
      accessTokenEncrypted: encryptSecretRequired(tokenData.access_token),
      accessTokenExpiresAt,
      ...(tokenData.refresh_token && {
        refreshTokenEncrypted: encryptSecretRequired(tokenData.refresh_token),
      }),
    },
  })

  return tokenData.access_token
}

export async function googleApiRequest({
  userId,
  account = null,
  path,
  method = "GET",
  body,
}) {
  const accessToken = await getGoogleAccessToken(userId, account)
  const response = await fetch(new URL(path, GOOGLE_API_BASE_URL), {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  })
  const payload = await response.json().catch(() => null)

  if (!response.ok) {
    const reason = payload?.error?.errors?.[0]?.reason || payload?.error?.status || "GOOGLE_API_ERROR"
    throw new GoogleSheetsApiError("Google Sheets request failed", {
      status: response.status === 401 ? 409 : 502,
      reason,
    })
  }

  return payload
}

export async function getGoogleAccountEmail(accessToken) {
  const response = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) return null
  const payload = await response.json().catch(() => null)
  return typeof payload?.email === "string" ? payload.email : null
}

export async function getGoogleSpreadsheet(userId, account, spreadsheetId) {
  if (!/^[\w-]{10,200}$/.test(String(spreadsheetId || ""))) {
    throw new GoogleSheetsApiError("Spreadsheet ID is invalid", {
      status: 400,
      reason: "INVALID_SPREADSHEET_ID",
    })
  }

  const fields = encodeURIComponent(
    "spreadsheetId,properties(title),sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount)))"
  )
  return googleApiRequest({
    userId,
    account,
    path: `/sheets/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=${fields}`,
  })
}

export async function getGoogleWorksheetHeaders({
  userId,
  account,
  spreadsheetId,
  worksheetId,
  headerRow,
}) {
  const spreadsheet = await getGoogleSpreadsheet(userId, account, spreadsheetId)
  const sheet = spreadsheet.sheets?.find(({ properties }) => properties?.sheetId === worksheetId)
  if (!sheet) {
    throw new GoogleSheetsApiError("Worksheet was not found", {
      status: 404,
      reason: "WORKSHEET_NOT_FOUND",
    })
  }

  const title = String(sheet.properties.title || "").replace(/'/g, "''")
  const range = `'${title}'!${headerRow}:${headerRow}`
  const values = await googleApiRequest({
    userId,
    account,
    path: `/sheets/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`,
  })
  const headers = Array.isArray(values.values?.[0])
    ? values.values[0].map((value) => String(value ?? "").trim())
    : []

  return { spreadsheet, sheet: sheet.properties, headers }
}

export function validateGoogleSheetsColumnMapping(mapping, headerCount) {
  const required = [
    "externalOrderId",
    "customerName",
    "customerPhone",
    "address",
    "productName",
    "quantity",
    "totalAmount",
  ]
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    return { valid: false, error: "Column mapping must be an object" }
  }

  for (const field of required) {
    if (!Number.isInteger(mapping[field]) || mapping[field] < 0 || mapping[field] >= headerCount) {
      return { valid: false, error: `A valid ${field} column is required` }
    }
  }

  const entries = Object.entries(mapping)
  if (entries.some(([, index]) => !Number.isInteger(index) || index < 0 || index >= headerCount)) {
    return { valid: false, error: "Column mapping contains an invalid column" }
  }
  if (new Set(entries.map(([, index]) => index)).size !== entries.length) {
    return { valid: false, error: "Each order field must use a different column" }
  }

  return { valid: true }
}
