const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-for-unit-tests";

const { authenticateJwt } = require("../middleware/authMiddleware");
const pool = require("../config/dbconfig");
const DeviceHealthModel = require("../model/DeviceHealthModel");
const DeviceHealthController = require("../controller/DeviceHealthController");

test.after(async () => {
  await pool.end();
});

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("authenticateJwt rejects missing, malformed, invalid, and expired tokens", () => {
  const cases = [
    { headers: {}, expectedMsg: /required/i },
    { headers: { authorization: "Basic abc" }, expectedMsg: /required/i },
    { headers: { authorization: "Bearer invalid.token.here" }, expectedMsg: /invalid/i },
    {
      headers: {
        authorization: `Bearer ${jwt.sign({ user_id: 7 }, process.env.JWT_SECRET, { expiresIn: -10 })}`,
      },
      expectedMsg: /expired/i,
    },
  ];

  for (const tc of cases) {
    const req = { headers: tc.headers };
    const res = createMockRes();
    let calledNext = false;
    authenticateJwt(req, res, () => {
      calledNext = true;
    });
    assert.equal(calledNext, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, tc.expectedMsg);
  }
});

test("authenticateJwt sets req.auth.user_id on valid Bearer JWT", () => {
  const token = jwt.sign({ user_id: 42 }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = createMockRes();
  let calledNext = false;

  authenticateJwt(req, res, () => {
    calledNext = true;
  });

  assert.equal(calledNext, true);
  assert.deepEqual(req.auth, { user_id: 42 });
});

test("computeDeviceHealthView maps all 4 UI dot states accurately", () => {
  // 1. Green: online + enabled + service connected
  const green = DeviceHealthModel.computeDeviceHealthView(
    {
      user_id: 1,
      device_id: "dev-1",
      accessibility_enabled: 1,
      accessibility_service_running: 1,
      accessibility_status: "ENABLED",
      last_heartbeat_at: "2026-12-16 12:00:00",
      seconds_since_heartbeat: 120,
    },
    3600,
  );
  assert.equal(green.health_indicator, "green");
  assert.equal(green.connection_state, "ONLINE");
  assert.equal(green.is_online, true);

  // 2. Yellow: online + disabled in settings
  const yellow = DeviceHealthModel.computeDeviceHealthView(
    {
      user_id: 2,
      device_id: "dev-2",
      accessibility_enabled: 0,
      accessibility_service_running: 0,
      accessibility_status: "DISABLED",
      last_heartbeat_at: "2026-12-16 12:00:00",
      seconds_since_heartbeat: 300,
    },
    3600,
  );
  assert.equal(yellow.health_indicator, "yellow");
  assert.equal(yellow.connection_state, "ONLINE");

  // 3. Red: online + enabled in settings + service disconnected
  const red = DeviceHealthModel.computeDeviceHealthView(
    {
      user_id: 3,
      device_id: "dev-3",
      accessibility_enabled: 1,
      accessibility_service_running: 0,
      accessibility_status: "DISCONNECTED",
      last_heartbeat_at: "2026-12-16 12:00:00",
      seconds_since_heartbeat: 600,
    },
    3600,
  );
  assert.equal(red.health_indicator, "red");
  assert.equal(red.connection_state, "ONLINE");

  // 4a. Grey: offline (stale heartbeat > threshold)
  const greyOffline = DeviceHealthModel.computeDeviceHealthView(
    {
      user_id: 4,
      device_id: "dev-4",
      accessibility_enabled: 1,
      accessibility_service_running: 1,
      accessibility_status: "ENABLED",
      last_heartbeat_at: "2026-12-16 10:00:00",
      seconds_since_heartbeat: 3601,
    },
    3600,
  );
  assert.equal(greyOffline.health_indicator, "grey");
  assert.equal(greyOffline.connection_state, "OFFLINE");
  assert.equal(greyOffline.is_online, false);

  // 4b. Grey: unknown (no heartbeat)
  const greyUnknown = DeviceHealthModel.computeDeviceHealthView(
    {
      user_id: 5,
      device_id: null,
      accessibility_enabled: 0,
      accessibility_service_running: 0,
      last_heartbeat_at: null,
      seconds_since_heartbeat: null,
    },
    3600,
  );
  assert.equal(greyUnknown.health_indicator, "grey");
  assert.equal(greyUnknown.connection_state, "UNKNOWN");
  assert.equal(greyUnknown.is_online, false);
});

test("HTTP integration: POST /api/device-health/heartbeat and GET /api/device-health/status", async () => {
  const originalUpsert = DeviceHealthModel.upsertHeartbeat;
  const originalGetStatuses = DeviceHealthModel.getDeviceHealthStatuses;

  let capturedUpsertArg = null;
  DeviceHealthModel.upsertHeartbeat = async (payload) => {
    capturedUpsertArg = payload;
    return {
      user_id: payload.user_id,
      device_id: payload.device_id,
      accessibility_enabled: payload.accessibility_enabled,
      accessibility_service_running: payload.accessibility_service_running,
      accessibility_status: DeviceHealthModel.deriveAccessibilityStatus(
        payload.accessibility_enabled,
        payload.accessibility_service_running,
      ),
      last_heartbeat_at: "2026-12-16 12:30:00",
      server_time: "2026-12-16 12:30:00",
      next_heartbeat_sec: 900,
    };
  };

  DeviceHealthModel.getDeviceHealthStatuses = async (filters) => {
    return [
      DeviceHealthModel.computeDeviceHealthView(
        {
          user_id: filters.user_id || 42,
          device_id: "install-uuid-1234",
          device_model: "Pixel 8",
          app_version: "1.0",
          accessibility_enabled: 1,
          accessibility_service_running: 1,
          accessibility_status: "ENABLED",
          last_heartbeat_at: "2026-12-16 12:30:00",
          seconds_since_heartbeat: 45,
        },
        3600,
      ),
    ];
  };

  const app = express();
  app.use(express.json());
  app.post("/api/device-health/heartbeat", authenticateJwt, DeviceHealthController.recordHeartbeat);
  app.get("/api/device-health/status", authenticateJwt, DeviceHealthController.getDeviceHealthStatus);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const validToken = jwt.sign({ user_id: 42 }, process.env.JWT_SECRET, { expiresIn: "1h" });

  try {
    // Unauthenticated request -> 401
    const unauthRes = await fetch(`${baseUrl}/api/device-health/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: "install-uuid-1234",
        accessibility_enabled: true,
        accessibility_service_running: true,
      }),
    });
    assert.equal(unauthRes.status, 401);

    // Spoofed user_id in body -> 403
    const spoofRes = await fetch(`${baseUrl}/api/device-health/heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${validToken}`,
      },
      body: JSON.stringify({
        user_id: 999,
        device_id: "install-uuid-1234",
        accessibility_enabled: true,
        accessibility_service_running: true,
      }),
    });
    assert.equal(spoofRes.status, 403);

    // Invalid payload -> 400
    const badRes = await fetch(`${baseUrl}/api/device-health/heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${validToken}`,
      },
      body: JSON.stringify({
        device_id: "x",
        accessibility_enabled: "yes",
        accessibility_service_running: true,
      }),
    });
    assert.equal(badRes.status, 400);

    // Valid heartbeat -> 200 and user_id derived from JWT (42)
    const okRes = await fetch(`${baseUrl}/api/device-health/heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${validToken}`,
      },
      body: JSON.stringify({
        device_id: "install-uuid-1234",
        accessibility_enabled: true,
        accessibility_service_running: false,
        battery_level: 84,
        network_type: "wifi",
        device_model: "Pixel 8",
        manufacturer: "Google",
        android_version: "14",
        app_version: "1.0",
        event_trigger: "state_change",
      }),
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.success, true);
    assert.equal(okBody.data.user_id, 42);
    assert.equal(okBody.data.accessibility_status, "DISCONNECTED");
    assert.equal(capturedUpsertArg.user_id, 42);

    // GET status -> 200
    const statusRes = await fetch(`${baseUrl}/api/device-health/status?user_id=42`, {
      headers: { Authorization: `Bearer ${validToken}` },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.success, true);
    assert.equal(statusBody.data.length, 1);
    assert.equal(statusBody.data[0].user_id, 42);
    assert.equal(statusBody.data[0].health_indicator, "green");
  } finally {
    DeviceHealthModel.upsertHeartbeat = originalUpsert;
    DeviceHealthModel.getDeviceHealthStatuses = originalGetStatuses;
    await new Promise((resolve) => server.close(resolve));
  }
});

test("HTTP integration: POST /api/device-health/refresh-token refreshes expired valid-signature JWT", async () => {
  const originalUserExists = DeviceHealthModel.userExists;
  DeviceHealthModel.userExists = async (uid) => uid === 101;

  const app = express();
  app.use(express.json());
  app.post("/api/device-health/refresh-token", DeviceHealthController.refreshToken);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Forged signature -> 401
    const forgedToken = jwt.sign({ user_id: 101 }, "wrong-secret", { expiresIn: "1h" });
    const forgedRes = await fetch(`${baseUrl}/api/device-health/refresh-token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${forgedToken}` },
    });
    assert.equal(forgedRes.status, 401);

    // Expired token with valid signature for existing user -> 200 + fresh valid JWT
    const expiredToken = jwt.sign({ user_id: 101 }, process.env.JWT_SECRET, { expiresIn: -3600 });
    const okRes = await fetch(`${baseUrl}/api/device-health/refresh-token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.success, true);
    assert.equal(okBody.user_id, 101);
    const verified = jwt.verify(okBody.token, process.env.JWT_SECRET);
    assert.equal(verified.user_id, 101);

    // Non-existent user -> 401
    const ghostToken = jwt.sign({ user_id: 9999 }, process.env.JWT_SECRET, { expiresIn: -10 });
    const ghostRes = await fetch(`${baseUrl}/api/device-health/refresh-token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ghostToken}` },
    });
    assert.equal(ghostRes.status, 401);
  } finally {
    DeviceHealthModel.userExists = originalUserExists;
    await new Promise((resolve) => server.close(resolve));
  }
});
