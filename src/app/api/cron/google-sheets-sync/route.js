import { timingSafeEqual } from "crypto"
import { errorResponse, successResponse } from "@/lib/response"
import {
  markGoogleSheetsOrdersWithoutResponse,
  syncDueGoogleSheetsIntegrations,
} from "@/lib/googleSheetsSync"

function isAuthorized(request) {
  const secret = process.env.CRON_SECRET
  const authorization = request.headers.get("authorization") || ""
  if (!secret || !authorization.startsWith("Bearer ")) return false

  const supplied = Buffer.from(authorization.slice(7))
  const expected = Buffer.from(secret)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

export async function GET(request) {
  if (!process.env.CRON_SECRET) {
    return errorResponse("Cron authentication is not configured", 503)
  }
  if (!isAuthorized(request)) {
    return errorResponse("Unauthorized", 401)
  }

  try {
    const [integrations, noResponseOrders] = await Promise.all([
      syncDueGoogleSheetsIntegrations(),
      markGoogleSheetsOrdersWithoutResponse(),
    ])
    return successResponse({
      integrations,
      noResponseOrders,
    })
  } catch (error) {
    console.error("Google Sheets scheduled sync failed:", error?.message || error)
    return errorResponse("تعذر تشغيل مزامنة Google Sheets", 500)
  }
}
