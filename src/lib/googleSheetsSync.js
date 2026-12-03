import { prisma } from "@/lib/prisma"
import {
  getGoogleAccountForUser,
  getGoogleWorksheetHeaders,
  googleApiRequest,
} from "@/lib/googleSheets"
import { normalizePhone } from "@/lib/phone"
import { decryptAgentSecrets } from "@/lib/secretCrypto"
import { sendAgentWhatsAppTemplate } from "@/lib/whatsappProvider"
import {
  applyOrderCancellationSideEffects,
  applyOrderCountedSideEffects,
  applyOrderEditSideEffects,
  isCountedStatus,
} from "@/lib/orderLifecycle"

const ORDER_FIELDS = [
  "externalOrderId",
  "customerName",
  "customerPhone",
  "address",
  "productName",
  "quantity",
  "totalAmount",
  "city",
  "fulfillmentStatus",
  "confirmationStatus",
]
const ORDER_STATUSES = new Set(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "CANCELLED"])
const CONFIRMATION_STATUSES = new Set([
  "NOT_REQUIRED",
  "NOT_STARTED",
  "WAITING",
  "CONFIRMED",
  "CANCELLED",
  "NO_RESPONSE",
])
const MAX_ROWS_PER_SYNC = 1000
const ROW_BATCH_SIZE = 500

function cleanText(value) {
  return String(value ?? "").trim()
}

function parseNumber(value, field) {
  const raw = cleanText(value).replace(/\s/g, "")
  const normalized = raw.includes(",") && !raw.includes(".")
    ? raw.replace(",", ".")
    : raw.replace(/,/g, "")
  const number = Number(normalized.replace(/[^\d.-]/g, ""))
  if (!Number.isFinite(number)) throw new Error(`Invalid ${field}`)
  return number
}

function parseEnum(value, allowed, field) {
  const raw = cleanText(value).toUpperCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
  const aliases = field === "fulfillment status"
    ? {
        "EN ATTENTE": "PENDING",
        "A CONFIRMER": "PENDING",
        "CONFIRMEE": "CONFIRMED",
        "EXPEDIEE": "SHIPPED",
        "EN COURS DE LIVRAISON": "SHIPPED",
        "LIVREE": "DELIVERED",
        "ANNULEE": "CANCELLED",
        "ملغي": "CANCELLED",
        "ملغاة": "CANCELLED",
        "مؤكد": "CONFIRMED",
        "تم التوصيل": "DELIVERED",
        "تم الشحن": "SHIPPED",
        "في الانتظار": "PENDING",
      }
    : {
        "EN ATTENTE": "WAITING",
        "EN COURS": "WAITING",
        "NON COMMENCEE": "NOT_STARTED",
        "CONFIRMEE": "CONFIRMED",
        "ANNULEE": "CANCELLED",
        "SANS REPONSE": "NO_RESPONSE",
        "NO RESPONSE": "NO_RESPONSE",
        "غير مؤكد": "NOT_STARTED",
        "في الانتظار": "WAITING",
        "مؤكد": "CONFIRMED",
        "ملغي": "CANCELLED",
        "بلا جواب": "NO_RESPONSE",
      }
  const normalized = aliases[raw] || raw.replace(/[\s-]+/g, "_")
  if (!normalized) return null
  if (!allowed.has(normalized)) throw new Error(`Invalid ${field}`)
  return normalized
}

function columnName(index) {
  let value = index + 1
  let result = ""
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

function quoteSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`
}

function readMappedRow(row, mapping) {
  const values = {}
  for (const field of ORDER_FIELDS) {
    const column = mapping[field]
    if (Number.isInteger(column)) values[field] = row[column] ?? ""
  }

  const phone = normalizePhone(values.customerPhone)
  const quantity = parseNumber(values.quantity, "quantity")
  const totalAmount = parseNumber(values.totalAmount, "total amount")
  const optInValue = Number.isInteger(mapping.whatsappOptIn)
    ? cleanText(row[mapping.whatsappOptIn]).toLowerCase()
    : ""
  if (!cleanText(values.externalOrderId) ||
      !cleanText(values.customerName) ||
      !phone ||
      !cleanText(values.address) ||
      !cleanText(values.productName) ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 100 ||
      totalAmount < 0) {
    throw new Error("Order row is missing valid required fields")
  }

  return {
    externalOrderId: cleanText(values.externalOrderId),
    customerName: cleanText(values.customerName),
    customerPhone: phone,
    address: cleanText(values.address),
    productName: cleanText(values.productName),
    quantity,
    totalAmount,
    city: cleanText(values.city) || null,
    fulfillmentStatus: parseEnum(values.fulfillmentStatus, ORDER_STATUSES, "fulfillment status"),
    confirmationStatus: parseEnum(values.confirmationStatus, CONFIRMATION_STATUSES, "confirmation status"),
    whatsappOptIn: ["1", "true", "yes", "oui", "نعم", "موافق", "موافقة"].includes(optInValue),
  }
}

function snapshotForOrder(order, mapping, externalOrderId = order.externalOrderId) {
  const snapshot = {}
  for (const field of ORDER_FIELDS) {
    if (!Number.isInteger(mapping[field])) continue
    const value = field === "externalOrderId"
      ? externalOrderId
      : field === "fulfillmentStatus"
        ? order.status
        : order[field]
    snapshot[field] = value ?? null
  }
  return snapshot
}

function valuesMatch(left, right) {
  if (left == null && right == null) return true
  if (typeof left === "number" || typeof right === "number") {
    return Number(left) === Number(right)
  }
  return String(left ?? "") === String(right ?? "")
}

function buildRowUpdates({ row, rowNumber, mapping, sheetOrder, order }) {
  const updateData = {}
  const cellsToWrite = []
  let conflict = false
  const previous = sheetOrder.lastSyncedSnapshot || {}

  for (const field of ORDER_FIELDS) {
    if (!Number.isInteger(mapping[field])) continue
    const remoteValue = sheetOrder[field]
    const localValue = field === "externalOrderId"
      ? sheetOrder.linkedExternalOrderId
      : field === "fulfillmentStatus"
        ? order.status
        : order[field] ?? null
    const previousValue = previous[field]
    const remoteChanged = !valuesMatch(remoteValue, previousValue)
    const localChanged = !valuesMatch(localValue, previousValue)

    if (remoteChanged && localChanged && !valuesMatch(remoteValue, localValue)) {
      conflict = true
      continue
    }

    if (remoteChanged && !valuesMatch(remoteValue, localValue)) {
      updateData[field] = remoteValue
    } else if (localChanged && !valuesMatch(localValue, remoteValue)) {
      cellsToWrite.push({
        range: `${quoteSheetTitle(sheetOrder.worksheetTitle)}!${columnName(mapping[field])}${rowNumber}`,
        values: [[localValue ?? ""]],
      })
      row[mapping[field]] = localValue ?? ""
    }
  }

  return { updateData, cellsToWrite, conflict }
}

async function writeCells({ userId, account, integration, cellsToWrite }) {
  if (!cellsToWrite.length) return
  await googleApiRequest({
    userId,
    account,
    method: "POST",
    path: `/sheets/v4/spreadsheets/${encodeURIComponent(integration.spreadsheetId)}/values:batchUpdate`,
    body: {
      valueInputOption: "RAW",
      data: cellsToWrite,
    },
  })
}

async function importOrder({ userId, integration, rowNumber, sheetOrder }) {
  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.upsert({
      where: {
        userId_phone: {
          userId,
          phone: sheetOrder.customerPhone,
        },
      },
      update: {
        name: sheetOrder.customerName,
        lastSeen: new Date(),
      },
      create: {
        userId,
        phone: sheetOrder.customerPhone,
        name: sheetOrder.customerName,
      },
    })
    const order = await tx.order.create({
      data: {
        userId,
        customerId: customer.id,
        customerName: sheetOrder.customerName,
        customerPhone: sheetOrder.customerPhone,
        productName: sheetOrder.productName,
        quantity: sheetOrder.quantity,
        totalAmount: sheetOrder.totalAmount,
        city: sheetOrder.city,
        address: sheetOrder.address,
        status: sheetOrder.fulfillmentStatus || "PENDING",
        confirmationStatus: sheetOrder.confirmationStatus || "NOT_STARTED",
        isDraft: false,
      },
    })
    const link = await tx.googleSheetsOrderLink.create({
      data: {
        userId,
        integrationId: integration.id,
        orderId: order.id,
        externalOrderId: sheetOrder.externalOrderId,
        sheetRowNumber: rowNumber,
        lastSyncedSnapshot: snapshotForOrder(sheetOrder, integration.columnMapping),
        syncState: "SYNCED",
        lastSyncedAt: new Date(),
      },
    })
    return { order, link }
  })
}

function renderConfirmationPreview(template, order) {
  const values = {
    name: order.customerName,
    customername: order.customerName,
    product: order.productName,
    productname: order.productName,
    quantity: order.quantity,
    amount: order.totalAmount,
    price: order.totalAmount,
  }
  return String(template || "").replace(
    /\{\{\s*(name|customerName|product|productName|quantity|amount|price)\s*\}\}|\{\s*(name|customerName|product|productName|quantity|amount|price)\s*\}/gi,
    (match, doubleBraceKey, singleBraceKey) =>
      String(values[String(doubleBraceKey || singleBraceKey).toLowerCase()] ?? "")
  )
}

async function sendInitialConfirmation({ userId, integration, order, optedIn }) {
  if (!optedIn ||
      order.confirmationStatus !== "NOT_STARTED" ||
      order.status === "CANCELLED" ||
      order.confirmationAttempts >= 3) {
    return
  }

  const storedAgent = await prisma.agent.findUnique({ where: { userId } })
  if (!storedAgent) {
    await prisma.googleSheetsOrderLink.updateMany({
      where: { orderId: order.id },
      data: { syncState: "ERROR", lastError: "WhatsApp agent configuration was not found" },
    })
    return
  }
  const agent = decryptAgentSecrets(storedAgent)
  const isTwilio = agent.waProvider === "twilio"
  const hasTemplate = isTwilio
    ? Boolean(integration.twilioContentSid && integration.confirmationTemplatePreview)
    : Boolean(integration.confirmationTemplateName && integration.confirmationTemplatePreview)
  const hasCredentials = isTwilio
    ? Boolean(agent.twilioAccountSid && agent.twilioAuthToken && agent.twilioPhoneNumber)
    : Boolean(agent.whatsappPhoneId && agent.whatsappToken)
  if (!hasTemplate || !hasCredentials) {
    await prisma.googleSheetsOrderLink.updateMany({
      where: { orderId: order.id },
      data: {
        syncState: "ERROR",
        lastError: hasTemplate
          ? "WhatsApp provider credentials are not configured"
          : "WhatsApp confirmation template is not configured",
      },
    })
    return
  }

  let conversation = order.conversationId
    ? await prisma.conversation.findFirst({
        where: { id: order.conversationId, userId },
      })
    : null
  if (!conversation) {
    conversation = await prisma.conversation.findFirst({
      where: {
        userId,
        customerId: order.customerId,
        stage: { not: "ARCHIVED" },
      },
      orderBy: { updatedAt: "desc" },
    })
  }
  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        userId,
        customerId: order.customerId,
        stage: "CLOSING",
        score: 80,
        context: {},
      },
    })
  }

  await prisma.order.update({
    where: { id: order.id },
    data: {
      conversationId: conversation.id,
      confirmationAttempts: { increment: 1 },
    },
  })
  const result = await sendAgentWhatsAppTemplate(agent, {
    to: order.customerPhone,
    templateName: integration.confirmationTemplateName,
    language: integration.confirmationTemplateLanguage || "fr",
    contentSid: integration.twilioContentSid,
    bodyParameters: [
      order.customerName,
      order.productName,
      order.quantity,
      order.totalAmount,
    ],
  })
  if (!result.success) {
    console.error(`[GoogleSheets] Initial WhatsApp template failed for order ${order.id}:`, result.error)
    await prisma.googleSheetsOrderLink.updateMany({
      where: { orderId: order.id },
      data: {
        syncState: "ERROR",
        lastError: "Initial WhatsApp confirmation template failed",
      },
    })
    return
  }

  const sentAt = new Date()
  await prisma.order.update({
    where: { id: order.id },
    data: {
      confirmationStatus: "WAITING",
      confirmationSentAt: sentAt,
      lastCustomerContactAt: sentAt,
    },
  })
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      role: "AGENT",
      content: renderConfirmationPreview(integration.confirmationTemplatePreview, order),
    },
  })
  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { updatedAt: sentAt },
  })
}

async function syncExistingOrder({
  userId,
  account,
  integration,
  link,
  row,
  rowNumber,
  sheetOrder,
}) {
  const order = link.order
  if (!order || order.userId !== userId) {
    throw new Error("Linked order is not owned by the integration merchant")
  }

  const { updateData, cellsToWrite, conflict } = buildRowUpdates({
    row,
    rowNumber,
    mapping: integration.columnMapping,
    sheetOrder: {
      ...sheetOrder,
      worksheetTitle: integration.worksheetTitle,
      linkedExternalOrderId: link.externalOrderId,
      lastSyncedSnapshot: link.lastSyncedSnapshot,
    },
    order,
  })

  if (conflict) {
    await prisma.googleSheetsOrderLink.update({
      where: { id: link.id },
      data: {
        sheetRowNumber: rowNumber,
        syncState: "CONFLICT",
        lastError: "Both Wakil and Google Sheets changed the same order field",
      },
    })
    return { conflict: true }
  }

  let updatedOrder = order
  const { externalOrderId, fulfillmentStatus, ...orderFieldUpdates } = updateData
  const dbUpdateData = {
    ...orderFieldUpdates,
    ...(fulfillmentStatus !== undefined && { status: fulfillmentStatus }),
  }
  if (Object.keys(dbUpdateData).length) {
    const wasCounted = isCountedStatus(order.status)
    const nextPhone = dbUpdateData.customerPhone || order.customerPhone
    let nextCustomer = null
    if (nextPhone !== order.customerPhone) {
      nextCustomer = await prisma.customer.upsert({
        where: { userId_phone: { userId, phone: nextPhone } },
        update: {
          ...(dbUpdateData.customerName && { name: dbUpdateData.customerName }),
          lastSeen: new Date(),
        },
        create: {
          userId,
          phone: nextPhone,
          name: dbUpdateData.customerName || order.customerName,
        },
      })
    }
    updatedOrder = await prisma.order.update({
      where: { id: order.id },
      data: {
        ...dbUpdateData,
        ...(nextCustomer && { customerId: nextCustomer.id }),
      },
    })

    if (nextCustomer && nextCustomer.id !== order.customerId) {
      if (wasCounted) await applyOrderCancellationSideEffects(order)
      if (isCountedStatus(updatedOrder.status)) await applyOrderCountedSideEffects(updatedOrder)
    } else if (wasCounted && !isCountedStatus(updatedOrder.status)) {
      await applyOrderCancellationSideEffects(order)
    } else if (!wasCounted && isCountedStatus(updatedOrder.status)) {
      await applyOrderCountedSideEffects(updatedOrder)
    } else if (wasCounted && isCountedStatus(updatedOrder.status)) {
      await applyOrderEditSideEffects(order, updatedOrder)
    }
  }

  const hasChanges = Object.keys(updateData).length > 0 ||
    cellsToWrite.length > 0 ||
    rowNumber !== link.sheetRowNumber ||
    link.syncState !== "SYNCED"
  await writeCells({ userId, account, integration, cellsToWrite })
  if (hasChanges) {
    await prisma.googleSheetsOrderLink.update({
      where: { id: link.id },
      data: {
        ...(externalOrderId !== undefined && { externalOrderId }),
        sheetRowNumber: rowNumber,
        lastSyncedSnapshot: snapshotForOrder(
          updatedOrder,
          integration.columnMapping,
          externalOrderId ?? link.externalOrderId
        ),
        syncState: "SYNCED",
        lastSyncedAt: new Date(),
        lastError: null,
      },
    })
  }
  await sendInitialConfirmation({
    userId,
    integration,
    order: updatedOrder,
    optedIn: sheetOrder.whatsappOptIn,
  })
  return { updated: Object.keys(updateData).length > 0 || cellsToWrite.length > 0 }
}

async function syncIntegration(integration) {
  const now = new Date()
  const claimed = await prisma.googleSheetsIntegration.updateMany({
    where: {
      id: integration.id,
      userId: integration.userId,
      isEnabled: true,
      OR: [{ syncLockUntil: null }, { syncLockUntil: { lt: now } }],
    },
    data: {
      syncState: "RUNNING",
      syncLockUntil: new Date(now.getTime() + 4 * 60 * 1000),
    },
  })
  if (claimed.count !== 1) return { skipped: true }

  let rowsImported = 0
  let rowsUpdated = 0
  let rowsConflicted = 0
  let rowsFailed = 0
  try {
    const account = await getGoogleAccountForUser(integration.userId)
    if (account.id !== integration.accountId) throw new Error("Integration account ownership mismatch")
    const sheet = await getGoogleWorksheetHeaders({
      userId: integration.userId,
      account,
      spreadsheetId: integration.spreadsheetId,
      worksheetId: integration.worksheetId,
      headerRow: integration.headerRow,
    })
    const activeIntegration = {
      ...integration,
      worksheetTitle: sheet.sheet.title,
    }
    if (sheet.sheet.title !== integration.worksheetTitle) {
      await prisma.googleSheetsIntegration.update({
        where: { id: integration.id },
        data: { worksheetTitle: sheet.sheet.title },
      })
    }
    const lastRow = Math.max(
      sheet.sheet.gridProperties?.rowCount || integration.dataStartRow,
      integration.dataStartRow
    )
    const startRow = integration.syncCursorRow >= integration.dataStartRow &&
      integration.syncCursorRow <= lastRow
      ? integration.syncCursorRow
      : integration.dataStartRow
    const rowCount = Math.min(lastRow, startRow + MAX_ROWS_PER_SYNC - 1)
    const title = quoteSheetTitle(sheet.sheet.title)
    const mapping = integration.columnMapping
    for (let start = startRow; start <= rowCount; start += ROW_BATCH_SIZE) {
      const end = Math.min(start + ROW_BATCH_SIZE - 1, rowCount)
      const range = `${title}!${start}:${end}`
      const result = await googleApiRequest({
        userId: integration.userId,
        account,
        path: `/sheets/v4/spreadsheets/${encodeURIComponent(integration.spreadsheetId)}/values/${encodeURIComponent(range)}?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`,
      })
      const rows = result.values || []
      const externalOrderIds = [...new Set(rows
        .map((row) => cleanText(row[mapping.externalOrderId]))
        .filter(Boolean))]
      const existingLinks = externalOrderIds.length > 0
        ? await prisma.googleSheetsOrderLink.findMany({
            where: {
              integrationId: integration.id,
              externalOrderId: { in: externalOrderIds },
            },
            include: { order: true },
          })
        : []
      const linksByExternalId = new Map(existingLinks.map((link) => [link.externalOrderId, link]))
      const seenExternalOrderIds = new Set()
      for (let index = 0; index < rows.length; index += 1) {
        const rowNumber = start + index
        let sheetOrder
        try {
          sheetOrder = readMappedRow(rows[index], mapping)
        } catch (error) {
          if (rows[index]?.some((value) => cleanText(value))) {
            rowsFailed += 1
            console.warn(`[GoogleSheets] Ignoring invalid row ${rowNumber} in integration ${integration.id}: ${error.message}`)
          }
          continue
        }

        try {
          if (seenExternalOrderIds.has(sheetOrder.externalOrderId)) {
            const duplicateLink = linksByExternalId.get(sheetOrder.externalOrderId)
            if (duplicateLink) {
              await prisma.googleSheetsOrderLink.update({
                where: { id: duplicateLink.id },
                data: {
                  syncState: "CONFLICT",
                  lastError: "Duplicate Unique Order ID appears more than once in the worksheet",
                },
              })
            }
            rowsConflicted += 1
            continue
          }
          seenExternalOrderIds.add(sheetOrder.externalOrderId)
          const link = linksByExternalId.get(sheetOrder.externalOrderId)
          if (!link) {
            const merchantLink = await prisma.googleSheetsOrderLink.findUnique({
              where: {
                userId_externalOrderId: {
                  userId: integration.userId,
                  externalOrderId: sheetOrder.externalOrderId,
                },
              },
              select: { id: true },
            })
            if (merchantLink) {
              rowsConflicted += 1
              continue
            }
            const rowLink = await prisma.googleSheetsOrderLink.findFirst({
              where: { integrationId: integration.id, sheetRowNumber: rowNumber },
              select: { id: true },
            })
            if (rowLink) {
              await prisma.googleSheetsOrderLink.update({
                where: { id: rowLink.id },
                data: {
                  syncState: "CONFLICT",
                  lastError: "Unique Order ID changed in the linked spreadsheet row",
                },
              })
              rowsConflicted += 1
              continue
            }
            const created = await importOrder({
              userId: integration.userId,
              integration: activeIntegration,
              rowNumber,
              sheetOrder,
            })
            if (isCountedStatus(created.order.status)) {
              await applyOrderCountedSideEffects(created.order)
            }
            await sendInitialConfirmation({
              userId: integration.userId,
              integration: activeIntegration,
              order: created.order,
              optedIn: sheetOrder.whatsappOptIn,
            })
            rowsImported += 1
            continue
          }

          const result = await syncExistingOrder({
            userId: integration.userId,
            account,
            integration: activeIntegration,
            link,
            row: rows[index],
            rowNumber,
            sheetOrder,
          })
          if (result.conflict) rowsConflicted += 1
          if (result.updated) rowsUpdated += 1
        } catch (error) {
          if (error?.code === "P2002") {
            const duplicateLink = await prisma.googleSheetsOrderLink.findUnique({
              where: {
                userId_externalOrderId: {
                  userId: integration.userId,
                  externalOrderId: sheetOrder.externalOrderId,
                },
              },
              select: { id: true },
            })
            if (duplicateLink) {
              rowsConflicted += 1
              continue
            }
          }
          rowsFailed += 1
          const existingLink = await prisma.googleSheetsOrderLink.findUnique({
            where: {
              integrationId_externalOrderId: {
                integrationId: integration.id,
                externalOrderId: sheetOrder.externalOrderId,
              },
            },
            select: { id: true },
          })
          if (existingLink) {
            await prisma.googleSheetsOrderLink.update({
              where: { id: existingLink.id },
              data: { syncState: "ERROR", lastError: "Order row synchronization failed" },
            })
          }
          console.error(`[GoogleSheets] Row ${rowNumber} sync failed for integration ${integration.id}:`, error?.message || error)
        }
      }
    }

    const completedAt = new Date()
    await prisma.googleSheetsIntegration.update({
      where: { id: integration.id },
      data: {
        syncState: rowsFailed > 0 || rowsConflicted > 0 ? "ERROR" : "SUCCESS",
        lastSyncAt: completedAt,
        nextSyncAt: new Date(completedAt.getTime() + integration.pollIntervalMinutes * 60_000),
        syncCursorRow: rowCount >= lastRow ? integration.dataStartRow : rowCount + 1,
        syncLockUntil: null,
        failureCount: rowsFailed > 0 ? { increment: 1 } : 0,
        lastError: rowsConflicted > 0
          ? `${rowsConflicted} order row(s) require conflict resolution`
          : rowsFailed > 0
            ? `${rowsFailed} row(s) failed to synchronize`
            : null,
      },
    })
    return { integrationId: integration.id, rowsImported, rowsUpdated, rowsConflicted, rowsFailed }
  } catch (error) {
    const failureCount = integration.failureCount + 1
    const retryMinutes = Math.min(60, Math.max(5, integration.pollIntervalMinutes * (2 ** Math.min(failureCount, 4))))
    await prisma.googleSheetsIntegration.update({
      where: { id: integration.id },
      data: {
        syncState: "ERROR",
        failureCount,
        lastError: String(error?.message || "Google Sheets sync failed").slice(0, 1000),
        nextSyncAt: new Date(Date.now() + retryMinutes * 60_000),
        syncLockUntil: null,
      },
    })
    throw error
  }
}

export async function syncDueGoogleSheetsIntegrations({ limit = 10 } = {}) {
  const now = new Date()
  const integrations = await prisma.googleSheetsIntegration.findMany({
    where: {
      isEnabled: true,
      OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }],
      AND: [{ OR: [{ syncLockUntil: null }, { syncLockUntil: { lt: now } }] }],
    },
    orderBy: [{ nextSyncAt: "asc" }, { createdAt: "asc" }],
    take: Math.min(25, Math.max(1, limit)),
  })

  const results = []
  for (const integration of integrations) {
    try {
      results.push(await syncIntegration(integration))
    } catch (error) {
      results.push({
        integrationId: integration.id,
        error: String(error?.message || "Google Sheets sync failed"),
      })
    }
  }
  return results
}

export async function markGoogleSheetsOrdersWithoutResponse(now = new Date()) {
  const result = await prisma.order.updateMany({
    where: {
      confirmationStatus: "WAITING",
      confirmationSentAt: { lte: new Date(now.getTime() - 12 * 60 * 60 * 1000) },
    },
    data: { confirmationStatus: "NO_RESPONSE" },
  })
  return result.count
}
