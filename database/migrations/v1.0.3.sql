-- v1.0.3: 账号-设备绑定（设备归属 + 每设备独立阈值）
-- 用法：mysql -u root -p agri_iot < database/migrations/v1.0.3.sql
-- 注意：ALTER 语句只执行一次；重复执行会因列已存在而报错。

ALTER TABLE `devices`
  ADD COLUMN `owner_id` INT NULL DEFAULT NULL;

ALTER TABLE `thresholds`
  ADD COLUMN `device_id` VARCHAR(50) NULL DEFAULT NULL;

CREATE INDEX `ix_devices_owner_id` ON `devices` (`owner_id`);
CREATE INDEX `ix_thresholds_device_id` ON `thresholds` (`device_id`);
