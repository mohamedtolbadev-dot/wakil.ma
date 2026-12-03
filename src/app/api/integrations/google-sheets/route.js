import { getUserFromRequest } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  getGoogleAccountForUser,
  getGoogleWorksheetHeaders,
  GoogleSheetsApiError,
  validateGoogleSheetsColumnMapping,
} from "@/lib/googleSheets"
import { decryptSecret } from "@/lib/secretCrypto"
import { errorResponse, successResponse, unauthorizedResponse } from "@/lib/response"

export async function GET(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const [account, integrations] = await Promise.all([
      prisma.googleSheetsAccount.findUnique({
        where: { userId: user.id },
        select: {
          id: true,
          googleEmail: true,
          connectedAt: true,
          refreshTokenEncrypted: true,
        },
      }),
      prisma.googleSheetsIntegration.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          spreadsheetId: true,
          spreadsheetTitle: true,
          worksheetId: true,
          worksheetTitle: true,
          headerRow: true,
          dataStartRow: true,
          columnMapping: true,
          confirmationTemplateName: true,
          confirmationTemplateLanguage: true,
          confirmationTemplatePreview: true,
          twilioContentSid: true,
          twilioContentSid: true,
          isEnabled: true,
          pollIntervalMinutes: true,
          syncState: true,
          lastSyncAt: true,
          nextSyncAt: true,
          failureCount: true,
          lastError: true,
          createdAt: true,
        },
      }),
    ])

    return successResponse({
      account: account
        ? {
            id: account.id,
            googleEmail: account.googleEmail,
            connectedAt: account.connectedAt,
            connected: Boolean(account.refreshTokenEncrypted),
          }
        : { connected: false },
      integrations,
    })
  } catch (error) {
    console.error("GET Google Sheets integrations failed:", error?.message || error)
    return errorResponse("تعذر تحميل إعدادات Google Sheets", 500)
  }
}

export async function POST(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const body = await request.json()
    const {
      name,
      spreadsheetId,
      spreadsheetTitle,
      worksheetId,
      worksheetTitle,
      headerRow = 1,
      dataStartRow = 2,
      columnMapping,
      confirmationTemplateName,
      confirmationTemplateLanguage = "fr",
      confirmationTemplatePreview,
      twilioContentSid,
      pollIntervalMinutes = 5,
    } = body || {}

    if (
      typeof spreadsheetId !== "string" ||
      !/^[\w-]{10,200}$/.test(spreadsheetId) ||
      !Number.isInteger(worksheetId) ||
      worksheetId < 0 ||
      typeof worksheetTitle !== "string" ||
      !worksheetTitle.trim() ||
      !Number.isInteger(headerRow) ||
      headerRow < 1 ||
      !Number.isInteger(dataStartRow) ||
      dataStartRow <= headerRow ||
      ![5, 15, 30, 60].includes(pollIntervalMinutes)
    ) {
      return errorResponse("إعدادات Google Sheets غير صالحة", 400)
    }

    const account = await getGoogleAccountForUser(user.id)
    const result = await getGoogleWorksheetHeaders({
      userId: user.id,
      account,
      spreadsheetId,
      worksheetId,
      headerRow,
    })
    const mappingResult = validateGoogleSheetsColumnMapping(columnMapping, result.headers.length)
    if (!mappingResult.valid) return errorResponse(mappingResult.error, 400)
    if (
      (confirmationTemplateName !== undefined &&
        (typeof confirmationTemplateName !== "string" || confirmationTemplateName.length > 191 ||
          (confirmationTemplateName && !/^[a-z0-9_]+$/.test(confirmationTemplateName)))) ||
      typeof confirmationTemplateLanguage !== "string" ||
      !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(confirmationTemplateLanguage) ||
      (confirmationTemplatePreview !== undefined &&
        (typeof confirmationTemplatePreview !== "string" || confirmationTemplatePreview.length > 2000)) ||
      (twilioContentSid !== undefined &&
        (typeof twilioContentSid !== "string" || (twilioContentSid && !/^HX[a-fA-F0-9]{32}$/.test(twilioContentSid))))
    ) {
      return errorResponse("إعداد قالب WhatsApp غير صالح", 400)
    }

    if (Number.isInteger(columnMapping.whatsappOptIn)) {
      if (typeof confirmationTemplatePreview !== "string" || !confirmationTemplatePreview.trim()) {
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

    const integration = await prisma.googleSheetsIntegration.create({
      data: {
        userId: user.id,
        accountId: account.id,
        name: typeof name === "string" && name.trim()
          ? name.trim().slice(0, 100)
          : result.spreadsheet.properties?.title || "Google Sheets",
        spreadsheetId,
        spreadsheetTitle: typeof spreadsheetTitle === "string"
          ? spreadsheetTitle.trim().slice(0, 191)
          : result.spreadsheet.properties?.title || null,
        worksheetId,
        worksheetTitle: worksheetTitle.trim().slice(0, 191),
        headerRow,
        dataStartRow,
        columnMapping,
        confirmationTemplateName: confirmationTemplateName || null,
        confirmationTemplateLanguage,
        confirmationTemplatePreview: confirmationTemplatePreview?.trim() || null,
        twilioContentSid: twilioContentSid || null,
        pollIntervalMinutes,
      },
      select: { id: true, name: true, isEnabled: true },
    })

    return successResponse({ integration }, 201)
  } catch (error) {
    if (error?.code === "P2002") {
      return errorResponse("هاد الورقة مربوطة من قبل", 409)
    }
    if (error instanceof GoogleSheetsApiError) {
      return errorResponse(error.message, error.status)
    }
    if (error?.message === "Secret encryption is not configured") {
      return errorResponse("إعداد تشفير الأسرار غير متوفر على الخادم", 503)
    }
    console.error("POST Google Sheets integration failed:", error?.message || error)
    return errorResponse("تعذر حفظ إعداد Google Sheets", 500)
  }
}

export async function DELETE(request) {
  const user = await getUserFromRequest(request)
  if (!user) return unauthorizedResponse()

  try {
    const account = await prisma.googleSheetsAccount.findUnique({
      where: { userId: user.id },
    })
    if (!account) return successResponse({ disconnected: true, revoked: true })

    const refreshToken = decryptSecret(account.refreshTokenEncrypted)
    let revoked = !refreshToken
    if (refreshToken) {
      try {
        const response = await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken }),
          signal: AbortSignal.timeout(10000),
        })
        revoked = response.ok
        if (!revoked) {
          console.error("Google Sheets token revocation failed:", response.status)
        }
      } catch (error) {
        console.error("Google Sheets token revocation request failed:", error?.message || error)
      }
    }

    await prisma.$transaction([
      prisma.googleSheetsIntegration.updateMany({
        where: { userId: user.id },
        data: {
          isEnabled: false,
          syncState: "IDLE",
          nextSyncAt: null,
          syncLockUntil: null,
        },
      }),
      prisma.googleSheetsAccount.update({
        where: { id: account.id },
        data: {
          refreshTokenEncrypted: null,
          accessTokenEncrypted: null,
          accessTokenExpiresAt: null,
          connectedAt: null,
        },
      }),
    ])

    return successResponse({ disconnected: true, revoked })
  } catch (error) {
    console.error("DELETE Google Sheets account failed:", error?.message || error)
    return errorResponse("تعذر فصل حساب Google Sheets", 500)
  }
}
