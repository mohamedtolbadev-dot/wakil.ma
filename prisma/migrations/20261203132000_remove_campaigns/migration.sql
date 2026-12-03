DROP TABLE IF EXISTS `campaign_recipients`;
DROP TABLE IF EXISTS `campaigns`;
DROP TABLE IF EXISTS `campaign_templates`;

ALTER TABLE `customers`
  DROP COLUMN `lastMarketingSentAt`,
  DROP COLUMN `marketingOptInAt`,
  DROP COLUMN `marketingOptInSource`,
  DROP COLUMN `marketingOptOutAt`,
  DROP COLUMN `outboundBlocked`;
