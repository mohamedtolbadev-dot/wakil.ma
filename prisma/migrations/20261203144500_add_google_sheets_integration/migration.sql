ALTER TABLE `orders`
  ADD COLUMN `confirmationStatus` ENUM('NOT_REQUIRED', 'NOT_STARTED', 'WAITING', 'CONFIRMED', 'CANCELLED', 'NO_RESPONSE') NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN `confirmationSentAt` DATETIME(3) NULL,
  ADD COLUMN `lastCustomerContactAt` DATETIME(3) NULL,
  ADD COLUMN `confirmationAttempts` INTEGER NOT NULL DEFAULT 0,
  ADD INDEX `orders_confirmation_status_sent_idx` (`confirmationStatus`, `confirmationSentAt`),
  ADD INDEX `orders_conversation_id_idx` (`conversationId`);

CREATE TABLE `google_sheets_accounts` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `googleEmail` VARCHAR(191) NULL,
  `refreshTokenEncrypted` TEXT NULL,
  `accessTokenEncrypted` TEXT NULL,
  `accessTokenExpiresAt` DATETIME(3) NULL,
  `connectedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `gsa_user_id_key` (`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `google_sheets_oauth_states` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `stateHash` VARCHAR(191) NOT NULL,
  `codeVerifierEncrypted` TEXT NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `gsos_state_hash_key` (`stateHash`),
  INDEX `gsos_user_expiry_idx` (`userId`, `expiresAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `google_sheets_integrations` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL DEFAULT 'Google Sheets',
  `spreadsheetId` VARCHAR(191) NOT NULL,
  `spreadsheetTitle` VARCHAR(191) NULL,
  `worksheetId` INTEGER NOT NULL,
  `worksheetTitle` VARCHAR(191) NOT NULL,
  `headerRow` INTEGER NOT NULL DEFAULT 1,
  `dataStartRow` INTEGER NOT NULL DEFAULT 2,
  `columnMapping` JSON NULL,
  `confirmationTemplateName` VARCHAR(191) NULL,
  `confirmationTemplateLanguage` VARCHAR(191) NOT NULL DEFAULT 'fr',
  `confirmationTemplatePreview` TEXT NULL,
  `twilioContentSid` VARCHAR(191) NULL,
  `isEnabled` BOOLEAN NOT NULL DEFAULT false,
  `pollIntervalMinutes` INTEGER NOT NULL DEFAULT 5,
  `syncState` ENUM('IDLE', 'RUNNING', 'SUCCESS', 'ERROR') NOT NULL DEFAULT 'IDLE',
  `lastSyncAt` DATETIME(3) NULL,
  `nextSyncAt` DATETIME(3) NULL,
  `syncCursorRow` INTEGER NOT NULL DEFAULT 0,
  `syncLockUntil` DATETIME(3) NULL,
  `failureCount` INTEGER NOT NULL DEFAULT 0,
  `lastError` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `gsi_account_sheet_tab_key` (`accountId`, `spreadsheetId`, `worksheetId`),
  INDEX `gsi_user_enabled_due_idx` (`userId`, `isEnabled`, `nextSyncAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `google_sheets_order_links` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `integrationId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `externalOrderId` VARCHAR(191) NOT NULL,
  `sheetRowNumber` INTEGER NULL,
  `lastSyncedSnapshot` JSON NULL,
  `syncState` ENUM('PENDING', 'SYNCED', 'CONFLICT', 'ERROR') NOT NULL DEFAULT 'PENDING',
  `lastSyncedAt` DATETIME(3) NULL,
  `lastError` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `gsol_order_id_key` (`orderId`),
  UNIQUE INDEX `gsol_user_external_id_key` (`userId`, `externalOrderId`),
  UNIQUE INDEX `gsol_integration_external_id_key` (`integrationId`, `externalOrderId`),
  INDEX `gsol_integration_state_idx` (`integrationId`, `syncState`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
