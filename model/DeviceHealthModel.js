const pool = require("../config/dbconfig");

const DEFAULT_OFFLINE_THRESHOLD_SEC = 3600; // 60 minutes (4x 15-min WorkManager interval)

function getOfflineThresholdSeconds() {
  const parsed = parseInt(process.env.DEVICE_OFFLINE_THRESHOLD_SEC, 10);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_OFFLINE_THRESHOLD_SEC;
}

function deriveAccessibilityStatus(accessibilityEnabled, accessibilityServiceRunning) {
  if (accessibilityEnabled && accessibilityServiceRunning) return "ENABLED";
  if (!accessibilityEnabled) return "DISABLED";
  return "DISCONNECTED";
}

function computeDeviceHealthView(row, offlineThresholdSec = getOfflineThresholdSeconds()) {
  const hasHeartbeat = Boolean(row.last_heartbeat_at);
  const secondsSince =
    row.seconds_since_heartbeat !== null && row.seconds_since_heartbeat !== undefined
      ? Math.max(0, Number(row.seconds_since_heartbeat))
      : null;

  const isOnline =
    hasHeartbeat && secondsSince !== null && secondsSince <= offlineThresholdSec;

  const accessibilityEnabled = Boolean(Number(row.accessibility_enabled));
  const accessibilityServiceRunning = Boolean(
    Number(row.accessibility_service_running),
  );

  let connectionState = "UNKNOWN";
  let healthIndicator = "grey";
  let statusLabel = "Status unknown";

  if (!hasHeartbeat) {
    connectionState = "UNKNOWN";
    healthIndicator = "grey";
    statusLabel = "Device status unknown";
  } else if (!isOnline) {
    connectionState = "OFFLINE";
    healthIndicator = "grey";
    statusLabel = "Device offline";
  } else {
    connectionState = "ONLINE";
    if (accessibilityEnabled && accessibilityServiceRunning) {
      healthIndicator = "green";
      statusLabel = "Accessibility enabled and service connected";
    } else if (!accessibilityEnabled) {
      healthIndicator = "yellow";
      statusLabel = "Accessibility disabled in Android Settings";
    } else {
      healthIndicator = "red";
      statusLabel = "Accessibility enabled, service disconnected";
    }
  }

  return {
    user_id: Number(row.user_id),
    device_id: row.device_id || null,
    device_model: row.device_model || null,
    manufacturer: row.manufacturer || null,
    android_version: row.android_version || null,
    app_version: row.app_version || null,
    accessibility_enabled: accessibilityEnabled,
    accessibility_service_running: accessibilityServiceRunning,
    accessibility_status: row.accessibility_status || "UNKNOWN",
    battery_optimization_ignored:
      row.battery_optimization_ignored === null ||
      row.battery_optimization_ignored === undefined
        ? null
        : Boolean(Number(row.battery_optimization_ignored)),
    battery_level:
      row.battery_level === null || row.battery_level === undefined
        ? null
        : Number(row.battery_level),
    network_type: row.network_type || null,
    connection_state: connectionState,
    is_online: isOnline,
    health_indicator: healthIndicator,
    status_label: statusLabel,
    last_heartbeat_at: row.last_heartbeat_at || null,
    last_accessibility_change_at: row.last_accessibility_change_at || null,
    seconds_since_heartbeat: secondsSince,
  };
}

const DeviceHealthModel = {
  deriveAccessibilityStatus,
  computeDeviceHealthView,
  getOfflineThresholdSeconds,

  async userExists(userId) {
    const [rows] = await pool.execute(
      `SELECT user_id FROM users WHERE user_id = ? LIMIT 1`,
      [userId],
    );
    return rows.length > 0;
  },

  async upsertHeartbeat(data) {
    const {
      user_id,
      device_id,
      device_model = null,
      manufacturer = null,
      android_version = null,
      app_version = null,
      accessibility_enabled,
      accessibility_service_running,
      battery_optimization_ignored = null,
      battery_level = null,
      network_type = null,
      client_reported_at = null,
    } = data;

    const accessibilityStatus = deriveAccessibilityStatus(
      accessibility_enabled,
      accessibility_service_running,
    );

    const sql = `
      INSERT INTO device_health_status (
        user_id,
        device_id,
        device_model,
        manufacturer,
        android_version,
        app_version,
        accessibility_enabled,
        accessibility_service_running,
        accessibility_status,
        battery_optimization_ignored,
        battery_level,
        network_type,
        client_reported_at,
        last_heartbeat_at,
        last_accessibility_change_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
      ON DUPLICATE KEY UPDATE
        device_model = VALUES(device_model),
        manufacturer = VALUES(manufacturer),
        android_version = VALUES(android_version),
        app_version = VALUES(app_version),
        last_accessibility_change_at = IF(
          accessibility_enabled <> VALUES(accessibility_enabled)
          OR accessibility_service_running <> VALUES(accessibility_service_running),
          NOW(),
          last_accessibility_change_at
        ),
        accessibility_enabled = VALUES(accessibility_enabled),
        accessibility_service_running = VALUES(accessibility_service_running),
        accessibility_status = VALUES(accessibility_status),
        battery_optimization_ignored = VALUES(battery_optimization_ignored),
        battery_level = VALUES(battery_level),
        network_type = VALUES(network_type),
        client_reported_at = VALUES(client_reported_at),
        last_heartbeat_at = NOW()
    `;

    const params = [
      user_id,
      device_id,
      device_model,
      manufacturer,
      android_version,
      app_version,
      accessibility_enabled ? 1 : 0,
      accessibility_service_running ? 1 : 0,
      accessibilityStatus,
      battery_optimization_ignored === null
        ? null
        : battery_optimization_ignored
          ? 1
          : 0,
      battery_level,
      network_type,
      client_reported_at,
    ];

    await pool.execute(sql, params);

    const [rows] = await pool.execute(
      `SELECT
        user_id,
        device_id,
        accessibility_enabled,
        accessibility_service_running,
        accessibility_status,
        last_heartbeat_at,
        last_accessibility_change_at,
        NOW() AS server_time
      FROM device_health_status
      WHERE user_id = ? AND device_id = ?`,
      [user_id, device_id],
    );

    const saved = rows[0] || {};
    return {
      user_id: Number(user_id),
      device_id,
      accessibility_enabled: Boolean(accessibility_enabled),
      accessibility_service_running: Boolean(accessibility_service_running),
      accessibility_status: saved.accessibility_status || accessibilityStatus,
      last_heartbeat_at: saved.last_heartbeat_at || null,
      server_time: saved.server_time || null,
      next_heartbeat_sec: 900,
    };
  },

  async getDeviceHealthStatuses(filters = {}) {
    const { user_id, branch_id, category_id, manager_id } = filters;
    const activeBranchId = branch_id || category_id;
    const offlineThresholdSec = getOfflineThresholdSeconds();

    const params = [];
    let query = `
      SELECT
        d.user_id,
        d.device_id,
        d.device_model,
        d.manufacturer,
        d.android_version,
        d.app_version,
        d.accessibility_enabled,
        d.accessibility_service_running,
        d.accessibility_status,
        d.battery_optimization_ignored,
        d.battery_level,
        d.network_type,
        d.last_heartbeat_at,
        d.last_accessibility_change_at,
        TIMESTAMPDIFF(SECOND, d.last_heartbeat_at, NOW()) AS seconds_since_heartbeat
      FROM device_health_status d
      INNER JOIN (
        SELECT user_id, MAX(last_heartbeat_at) AS max_heartbeat_at
        FROM device_health_status
        GROUP BY user_id
      ) latest
        ON d.user_id = latest.user_id AND d.last_heartbeat_at = latest.max_heartbeat_at
      INNER JOIN users u ON d.user_id = u.user_id
    `;

    if (manager_id) {
      query += ` INNER JOIN assign_manager am ON d.user_id = am.user_id`;
    }

    query += ` WHERE 1 = 1`;

    if (manager_id) {
      query += ` AND am.manager_id = ?`;
      params.push(manager_id);
    }

    if (activeBranchId) {
      query += ` AND u.category_id = ?`;
      params.push(activeBranchId);
    }

    if (user_id) {
      query += ` AND d.user_id = ?`;
      params.push(user_id);
    }

    query += ` ORDER BY d.user_id ASC, d.id DESC`;

    const [rows] = await pool.query(query, params);

    // Deduplicate in case two devices for the same user had identical last_heartbeat_at
    const seenUsers = new Set();
    const results = [];
    for (const row of rows) {
      const uid = Number(row.user_id);
      if (seenUsers.has(uid)) continue;
      seenUsers.add(uid);
      results.push(computeDeviceHealthView(row, offlineThresholdSec));
    }

    return results;
  },
};

module.exports = DeviceHealthModel;
