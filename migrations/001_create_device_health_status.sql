-- Migration: Create device_health_status table for Android Accessibility health & heartbeat tracking
-- Safe, additive-only migration (does not modify existing tables or data)

CREATE TABLE IF NOT EXISTS device_health_status (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  device_id VARCHAR(128) NOT NULL,
  device_model VARCHAR(128) NULL,
  manufacturer VARCHAR(64) NULL,
  android_version VARCHAR(32) NULL,
  app_version VARCHAR(32) NULL,
  accessibility_enabled TINYINT(1) NOT NULL DEFAULT 0,
  accessibility_service_running TINYINT(1) NOT NULL DEFAULT 0,
  accessibility_status ENUM('ENABLED', 'DISABLED', 'DISCONNECTED', 'UNKNOWN') NOT NULL DEFAULT 'UNKNOWN',
  battery_optimization_ignored TINYINT(1) NULL,
  battery_level TINYINT UNSIGNED NULL,
  network_type VARCHAR(32) NULL,
  client_reported_at DATETIME NULL,
  last_heartbeat_at DATETIME NOT NULL,
  last_accessibility_change_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_device (user_id, device_id),
  KEY idx_user_heartbeat (user_id, last_heartbeat_at),
  KEY idx_last_heartbeat (last_heartbeat_at),
  KEY idx_accessibility_status (accessibility_status, last_heartbeat_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
