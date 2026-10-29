-- ----------------------------
-- v1.0.1 迁移：指令队列 + 设备执行器状态 + 心跳
-- 用法：mysql -u root -p agri_iot < database/migrations/v1.0.1.sql
-- 注意：ALTER 语句只执行一次；重复执行会因列已存在而报错。
-- ----------------------------

CREATE TABLE IF NOT EXISTS `device_commands` (
  `id` int NOT NULL AUTO_INCREMENT,
  `device_id` varchar(50) NOT NULL,
  `command` varchar(32) NOT NULL,
  `params` text NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `result` varchar(255) NULL DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `delivered_at` datetime NULL DEFAULT NULL,
  `executed_at` datetime NULL DEFAULT NULL,
  `expires_at` datetime NOT NULL,
  PRIMARY KEY (`id`) USING BTREE,
  KEY `ix_device_commands_device_status` (`device_id`, `status`),
  KEY `ix_device_commands_created_at` (`created_at`)
) ENGINE = InnoDB CHARACTER SET = utf8mb4 COLLATE = utf8mb4_unicode_ci ROW_FORMAT = Dynamic;

ALTER TABLE `devices`
  ADD COLUMN `light_state` varchar(8) NULL DEFAULT NULL,
  ADD COLUMN `control_mode` varchar(8) NULL DEFAULT NULL,
  ADD COLUMN `state_updated_at` datetime NULL DEFAULT NULL,
  ADD COLUMN `last_heard_at` datetime NULL DEFAULT NULL;
