const jwt = require("jsonwebtoken");
const DeviceHealthModel = require("../model/DeviceHealthModel");

const DEVICE_ID_REGEX = /^[A-Za-z0-9._:-]{4,128}$/;
const DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/;
const ALLOWED_NETWORK_TYPES = new Set(["wifi", "cellular", "ethernet", "none", "unknown"]);
const ALLOWED_TRIGGERS = new Set(["periodic", "state_change", "boot", "app_foreground", "login"]);

function sanitizeOptionalString(value, maxLen) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return null;
  return value.trim().slice(0, maxLen) || null;
}

function validateHeartbeatPayload(body) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object" };
  }

  const deviceId = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (!DEVICE_ID_REGEX.test(deviceId)) {
    return {
      error: "device_id is required and must be 4-128 characters (alphanumeric, ., _, :, -)",
    };
  }

  if (typeof body.accessibility_enabled !== "boolean") {
    return { error: "accessibility_enabled must be a boolean" };
  }

  if (typeof body.accessibility_service_running !== "boolean") {
    return { error: "accessibility_service_running must be a boolean" };
  }

  let batteryOptIgnored = null;
  if (
    body.battery_optimization_ignored !== undefined &&
    body.battery_optimization_ignored !== null
  ) {
    if (typeof body.battery_optimization_ignored !== "boolean") {
      return { error: "battery_optimization_ignored must be a boolean when provided" };
    }
    batteryOptIgnored = body.battery_optimization_ignored;
  }

  let batteryLevel = null;
  if (body.battery_level !== undefined && body.battery_level !== null) {
    const parsedBattery = Number(body.battery_level);
    if (!Number.isInteger(parsedBattery) || parsedBattery < 0 || parsedBattery > 100) {
      return { error: "battery_level must be an integer between 0 and 100" };
    }
    batteryLevel = parsedBattery;
  }

  let networkType = null;
  if (body.network_type !== undefined && body.network_type !== null && body.network_type !== "") {
    const normalized = String(body.network_type).trim().toLowerCase();
    networkType = ALLOWED_NETWORK_TYPES.has(normalized) ? normalized : "unknown";
  }

  let clientReportedAt = null;
  if (
    body.client_reported_at !== undefined &&
    body.client_reported_at !== null &&
    body.client_reported_at !== ""
  ) {
    const rawTs = String(body.client_reported_at).trim();
    if (!DATETIME_REGEX.test(rawTs)) {
      return {
        error: "client_reported_at must use 'YYYY-MM-DD HH:mm:ss' format when provided",
      };
    }
    clientReportedAt = rawTs.replace("T", " ");
  }

  const eventTrigger =
    typeof body.event_trigger === "string" &&
    ALLOWED_TRIGGERS.has(body.event_trigger.trim().toLowerCase())
      ? body.event_trigger.trim().toLowerCase()
      : "periodic";

  return {
    value: {
      device_id: deviceId,
      accessibility_enabled: body.accessibility_enabled,
      accessibility_service_running: body.accessibility_service_running,
      battery_optimization_ignored: batteryOptIgnored,
      battery_level: batteryLevel,
      network_type: networkType,
      device_model: sanitizeOptionalString(body.device_model, 128),
      manufacturer: sanitizeOptionalString(body.manufacturer, 64),
      android_version: sanitizeOptionalString(body.android_version, 32),
      app_version: sanitizeOptionalString(body.app_version, 32),
      client_reported_at: clientReportedAt,
      event_trigger: eventTrigger,
    },
  };
}

const DeviceHealthController = {
  validateHeartbeatPayload,

  async recordHeartbeat(req, res) {
    try {
      const authenticatedUserId = req.auth?.user_id;
      if (!authenticatedUserId) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      // Reject attempts to report health for another user_id
      if (
        req.body &&
        req.body.user_id !== undefined &&
        req.body.user_id !== null &&
        Number(req.body.user_id) !== authenticatedUserId
      ) {
        return res.status(403).json({
          success: false,
          message: "Authenticated user does not match requested user_id",
        });
      }

      const { error, value } = validateHeartbeatPayload(req.body);
      if (error) {
        return res.status(400).json({
          success: false,
          message: error,
        });
      }

      const result = await DeviceHealthModel.upsertHeartbeat({
        ...value,
        user_id: authenticatedUserId,
      });

      return res.status(200).json({
        success: true,
        message: "Device health updated",
        data: result,
      });
    } catch (error) {
      console.error("[DeviceHealth] recordHeartbeat error:", error.message);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to update device health",
      });
    }
  },

  async refreshToken(req, res) {
    try {
      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return res.status(500).json({
          success: false,
          message: "Authentication secret is not configured",
        });
      }

      const authHeader = req.headers.authorization || req.headers.Authorization;
      if (!authHeader || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          success: false,
          message: "Authorization Bearer token is required",
        });
      }

      const rawToken = authHeader.slice(7).trim();
      if (!rawToken) {
        return res.status(401).json({
          success: false,
          message: "Authorization Bearer token is empty",
        });
      }

      let decoded;
      try {
        // Verify cryptographic signature strictly; allow expired tokens to be refreshed
        decoded = jwt.verify(rawToken, secret, { ignoreExpiration: true });
      } catch {
        return res.status(401).json({
          success: false,
          message: "Invalid authorization token",
        });
      }

      const userId = Number(decoded?.user_id);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({
          success: false,
          message: "Token does not contain a valid user_id",
        });
      }

      const exists = await DeviceHealthModel.userExists(userId);
      if (!exists) {
        return res.status(401).json({
          success: false,
          message: "User account not found",
        });
      }

      const newToken = jwt.sign({ user_id: userId }, secret, { expiresIn: "30d" });
      return res.status(200).json({
        success: true,
        token: newToken,
        user_id: userId,
      });
    } catch (error) {
      console.error("[DeviceHealth] refreshToken error:", error.message);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to refresh token",
      });
    }
  },

  async getDeviceHealthStatus(req, res) {
    try {
      const { user_id, branch_id, category_id, manager_id } = req.query || {};
      const filters = {};

      if (user_id !== undefined && user_id !== "") {
        const parsed = Number(user_id);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return res.status(400).json({
            success: false,
            message: "user_id must be a positive integer",
          });
        }
        filters.user_id = parsed;
      }

      if (branch_id !== undefined && branch_id !== "") {
        const parsed = Number(branch_id);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return res.status(400).json({
            success: false,
            message: "branch_id must be a positive integer",
          });
        }
        filters.branch_id = parsed;
      }

      if (category_id !== undefined && category_id !== "") {
        const parsed = Number(category_id);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return res.status(400).json({
            success: false,
            message: "category_id must be a positive integer",
          });
        }
        filters.category_id = parsed;
      }

      if (manager_id !== undefined && manager_id !== "") {
        const parsed = Number(manager_id);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return res.status(400).json({
            success: false,
            message: "manager_id must be a positive integer",
          });
        }
        filters.manager_id = parsed;
      }

      const statuses = await DeviceHealthModel.getDeviceHealthStatuses(filters);
      return res.status(200).json({
        success: true,
        data: statuses,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to fetch device health status",
      });
    }
  },
};

module.exports = DeviceHealthController;
