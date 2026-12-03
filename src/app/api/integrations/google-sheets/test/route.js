import { getUserFromRequest } from "@/lib/auth"
import {
  getGoogleAccountForUser,
  getGoogleWorksheetHeaders,
  GoogleSheetsApiError,
  validateGoogleSheetsColumnMapping,
} from "@/lib/googleSheets"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"

export async function POST(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const body = await request.json()
    const { spreadsheetId, worksheetId, headerRow = 1, columnMapping } = body || {}
    if (
      typeof spreadsheetId !== "string" ||
      !Number.isInteger(worksheetId) ||
      worksheetId < 0 ||
      !Number.isInteger(headerRow) ||
      headerRow < 1
    ) {
      return errorResponse("حدد Spreadsheet وWorksheet وصف العناوين بشكل صحيح", 400)
    }

    const account = await getGoogleAccountForUser(user.id)
    const result = await getGoogleWorksheetHeaders({
      userId: user.id,
      account,
      spreadsheetId,
      worksheetId,
      headerRow,
    })
    const mapping = columnMapping === undefined
      ? null
      : validateGoogleSheetsColumnMapping(columnMapping, result.headers.length)

    return successResponse({
      connected: true,
      spreadsheetTitle: result.spreadsheet.properties?.title || "",
      worksheetTitle: result.sheet.title,
      headers: result.headers,
      mappingValid: mapping?.valid ?? null,
      mappingError: mapping?.valid === false ? mapping.error : null,
    })
  } catch (error) {
    if (error instanceof GoogleSheetsApiError) {
      console.error("POST Google Sheets connection test failed:", {
        status: error.status,
        reason: error.reason,
      })
      return errorResponse(error.message, error.status)
    }
    console.error("POST Google Sheets connection test failed:", error?.message || error)
    return errorResponse("تعذر اختبار اتصال Google Sheets", 500)
  }
}
