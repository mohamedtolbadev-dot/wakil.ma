import { getUserFromRequest } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  getGoogleAccountForUser,
  getGoogleWorksheetHeaders,
  GoogleSheetsApiError,
  validateGoogleSheetsColumnMapping,
} from "@/lib/googleSheets"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"

export async function PATCH(request, { params }) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const { id } = await params
    const body = await request.json()
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse("إعدادات Google Sheets غير صالحة", 400)
    }

    const existing = await prisma.googleSheetsIntegration.findFirst({
      where: { id, userId: user.id },
    })
    if (!existing) return errorResponse("إعداد Google Sheets غير موجود", 404)

    const pollIntervalMinutes = body.pollIntervalMinutes ?? existing.pollIntervalMinutes
    const headerRow = body.headerRow ?? existing.headerRow
    const dataStartRow = body.dataStartRow ?? existing.dataStartRow
    const confirmationTemplateName = body.confirmationTemplateName ?? existing.confirmationTemplateName ?? ""
    const confirmationTemplateLanguage = body.confirmationTemplateLanguage ?? existing.confirmationTemplateLanguage
    const confirmationTemplatePreview = body.confirmationTemplatePreview ?? existing.confirmationTemplatePreview ?? ""
    const twilioContentSid = body.twilioContentSid ?? existing.twilioContentSid ?? ""
    if (
      ![5, 15, 30, 60].includes(pollIntervalMinutes) ||
      !Number.isInteger(headerRow) ||
      headerRow < 1 ||
      !Number.isInteger(dataStartRow) ||
      dataStartRow <= headerRow ||
      (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) ||
      (body.isEnabled !== undefined && typeof body.isEnabled !== "boolean") ||
      (body.columnMapping !== undefined && (!body.columnMapping || typeof body.columnMapping !== "object" || Array.isArray(body.columnMapping))) ||
      (typeof confirmationTemplateName !== "string" || confirmationTemplateName.length > 191 ||
        (confirmationTemplateName && !/^[a-z0-9_]+$/.test(confirmationTemplateName))) ||
      (typeof confirmationTemplateLanguage !== "string" ||
        !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(confirmationTemplateLanguage)) ||
      (typeof confirmationTemplatePreview !== "string" || confirmationTemplatePreview.length > 2000) ||
      (typeof twilioContentSid !== "string" ||
        (twilioContentSid && !/^HX[a-fA-F0-9]{32}$/.test(twilioContentSid)))
    ) {
      return errorResponse("إعدادات Google Sheets غير صالحة", 400)
    }

    const columnMapping = body.columnMapping ?? existing.columnMapping
    if (body.isEnabled === true && Number.isInteger(columnMapping?.whatsappOptIn)) {
      if (!confirmationTemplatePreview.trim()) {
        return errorResponse("أدخل نص معاينة مطابقاً لقالب WhatsApp المعتمد", 400)
      }
      const agent = await prisma.agent.findUnique({
        where: { userId: user.id },
        select: { waProvider: true },
      })
      if (agent?.waProvider === "twilio" && !twilioContentSid) {
        return errorResponse("أدخل Twilio Content SID قبل تفعيل التواصل التلقائي", 400)
      }
      if (agent?.waProvider !== "twilio" && !confirmationTemplateName) {
        return errorResponse("أدخل اسم قالب Meta المعتمد قبل تفعيل التواصل التلقائي", 400)
      }
    }
    if (body.isEnabled === true || body.columnMapping !== undefined || body.headerRow !== undefined) {
      const account = await getGoogleAccountForUser(user.id)
      const result = await getGoogleWorksheetHeaders({
        userId: user.id,
        account,
        spreadsheetId: existing.spreadsheetId,
        worksheetId: existing.worksheetId,
        headerRow,
      })
      const mappingResult = validateGoogleSheetsColumnMapping(columnMapping, result.headers.length)
      if (!mappingResult.valid) return errorResponse(mappingResult.error, 400)
    }

    const updated = await prisma.googleSheetsIntegration.update({
      where: { id },
      data: {
        ...(body.name !== undefined && { name: body.name.trim().slice(0, 100) }),
        ...(body.columnMapping !== undefined && { columnMapping }),
        ...(body.headerRow !== undefined && { headerRow }),
        ...(body.dataStartRow !== undefined && { dataStartRow }),
        ...(body.pollIntervalMinutes !== undefined && { pollIntervalMinutes }),
        ...(body.confirmationTemplateName !== undefined && { confirmationTemplateName }),
        ...(body.confirmationTemplateLanguage !== undefined && { confirmationTemplateLanguage }),
        ...(body.confirmationTemplatePreview !== undefined && { confirmationTemplatePreview }),
        ...(body.twilioContentSid !== undefined && { twilioContentSid }),
        ...(body.isEnabled !== undefined && {
          isEnabled: body.isEnabled,
          syncState: "IDLE",
          nextSyncAt: body.isEnabled ? new Date() : null,
          syncLockUntil: null,
          ...(body.isEnabled && { failureCount: 0, lastError: null }),
        }),
      },
      select: {
        id: true,
        name: true,
        isEnabled: true,
        pollIntervalMinutes: true,
        syncState: true,
        nextSyncAt: true,
      },
    })

    return successResponse({ integration: updated })
  } catch (error) {
    if (error instanceof GoogleSheetsApiError) {
      return errorResponse(error.message, error.status)
    }
    console.error("PATCH Google Sheets integration failed:", error?.message || error)
    return errorResponse("تعذر تحديث إعداد Google Sheets", 500)
  }
}

export async function DELETE(request, { params }) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const { id } = await params
    const existing = await prisma.googleSheetsIntegration.findFirst({
      where: { id, userId: user.id },
      select: { id: true },
    })
    if (!existing) return errorResponse("إعداد Google Sheets غير موجود", 404)

    await prisma.googleSheetsIntegration.update({
      where: { id: existing.id },
      data: {
        isEnabled: false,
        syncState: "IDLE",
        nextSyncAt: null,
        syncLockUntil: null,
      },
    })
    return successResponse({ disabled: true })
  } catch (error) {
    console.error("DELETE Google Sheets integration failed:", error?.message || error)
    return errorResponse("تعذر إيقاف ربط Google Sheets", 500)
  }
}
