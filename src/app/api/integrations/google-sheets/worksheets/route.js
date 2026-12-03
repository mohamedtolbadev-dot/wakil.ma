import { getUserFromRequest } from "@/lib/auth"
import { getGoogleAccountForUser, getGoogleSpreadsheet, GoogleSheetsApiError } from "@/lib/googleSheets"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"

export async function GET(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const spreadsheetId = new URL(request.url).searchParams.get("spreadsheetId")
    const account = await getGoogleAccountForUser(user.id)
    const spreadsheet = await getGoogleSpreadsheet(user.id, account, spreadsheetId)
    const worksheets = (spreadsheet.sheets || []).map(({ properties }) => ({
      id: properties.sheetId,
      title: properties.title,
      index: properties.index,
      rowCount: properties.gridProperties?.rowCount || 0,
      columnCount: properties.gridProperties?.columnCount || 0,
    }))

    return successResponse({
      spreadsheetId: spreadsheet.spreadsheetId,
      title: spreadsheet.properties?.title || "",
      worksheets,
    })
  } catch (error) {
    if (error instanceof GoogleSheetsApiError) {
      console.error("GET Google Sheets worksheets request failed:", {
        status: error.status,
        reason: error.reason,
      })
      return errorResponse(error.message, error.status)
    }
    console.error("GET Google Sheets worksheets failed:", error?.message || error)
    return errorResponse("تعذر تحميل أوراق العمل", 500)
  }
}
