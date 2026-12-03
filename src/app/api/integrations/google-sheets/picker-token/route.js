import { getUserFromRequest } from "@/lib/auth"
import {
  getGoogleAccessToken,
  getGoogleAccountForUser,
  getGoogleSheetsOAuthConfig,
  GoogleSheetsApiError,
} from "@/lib/googleSheets"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"

export async function GET(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY
    if (!apiKey) return errorResponse("Google Picker API Key غير مضبوط", 503)

    const [account, { clientId }] = await Promise.all([
      getGoogleAccountForUser(user.id),
      Promise.resolve(getGoogleSheetsOAuthConfig()),
    ])
    const accessToken = await getGoogleAccessToken(user.id, account)
    return successResponse({ accessToken, clientId, apiKey })
  } catch (error) {
    if (error instanceof GoogleSheetsApiError) {
      return errorResponse(error.message, error.status)
    }
    if (error?.message === "Google Sheets OAuth is not configured") {
      return errorResponse("إعداد OAuth ديال Google Sheets ناقص في الخادم", 503)
    }
    console.error("GET Google Sheets Picker token failed:", error?.message || error)
    return errorResponse("تعذر تجهيز اختيار Spreadsheet", 500)
  }
}
