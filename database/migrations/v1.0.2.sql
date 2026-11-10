-- v1.0.2: 新设备 bangbangargo 接入（CO2、三路执行器、浇水安全参数）
-- 用法：mysql -u root -p agri_iot < database/migrations/v1.0.2.sql
-- 注意：ALTER 语句只执行一次；重复执行会因列已存在而报错。

ALTER TABLE sensor_data
  ADD COLUMN co2_ppm INT NULL COMMENT 'CO2 浓度 (ppm)，无效时为 NULL';

ALTER TABLE thresholds
  ADD COLUMN co2_min INT NOT NULL DEFAULT 600,
  ADD COLUMN co2_max INT NOT NULL DEFAULT 1500,
  ADD COLUMN brightness_max INT NOT NULL DEFAULT 80,
  ADD COLUMN pump_max_run_seconds INT NOT NULL DEFAULT 30,
  ADD COLUMN pump_cooldown_seconds INT NOT NULL DEFAULT 600;

ALTER TABLE devices
  ADD COLUMN led_mode VARCHAR(8) NULL,
  ADD COLUMN led_brightness INT NULL,
  ADD COLUMN fan_mode VARCHAR(8) NULL,
  ADD COLUMN fan_speed INT NULL,
  ADD COLUMN pump_mode VARCHAR(8) NULL,
  ADD COLUMN pump_speed INT NULL,
  ADD COLUMN actuator_updated_at DATETIME NULL;
