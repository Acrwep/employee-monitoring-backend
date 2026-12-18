const express = require("express");
const router = express.Router();
const MonitoringController = require("../controller/MonitoringController");
const DashboardController = require("../controller/DashboardController");
const DeviceHealthController = require("../controller/DeviceHealthController");
const { authenticateJwt } = require("../middleware/authMiddleware");
const {
  uploadRecording,
  uploadScreenshot,
} = require("../middleware/uploadMiddleware");

// Dashboard Routes
router.get("/category", DashboardController.getCategory);
router.get("/category/:id", DashboardController.getCategoryById);
router.post("/category", DashboardController.addCategory);
router.put("/category/:id", DashboardController.updateCategory);
router.delete("/category/:id", DashboardController.deleteCategory);
router.post("/dashboard/summary", DashboardController.getDashboardSummary);

// Auth Routes
router.post("/signup", MonitoringController.signup);
router.post("/login", MonitoringController.login);

// Monitoring Routes
router.get(
  "/activity-summary/:user_id",
  MonitoringController.getActivitySummary,
);

router.post("/add-logs", MonitoringController.addCallLog);
router.post("/call-logs", MonitoringController.getCallLogs);

router.post("/add-messages", MonitoringController.addMessage);
router.post("/messages", MonitoringController.getMessages);

router.post(
  "/add-recordings",
  uploadRecording.single("recording_file"),
  MonitoringController.addRecording,
);
router.post("/recordings", MonitoringController.getRecordings);

router.post("/add-web-activity", MonitoringController.addWebActivity);
router.post("/web-activity", MonitoringController.getWebActivity);

router.post("/add-app-usage", MonitoringController.addAppUsage);
router.post("/app-usage", MonitoringController.getAppUsage);

router.post(
  "/add-screenshot",
  uploadScreenshot.single("screenshot_file"),
  MonitoringController.addScreenshot,
);
router.post("/screenshots", MonitoringController.getScreenshots);

router.post("/add-notification", MonitoringController.addNotification);
router.post("/notifications", MonitoringController.getNotifications);

router.post("/add-whatsapp-chat-logs", MonitoringController.addWhatsappChatLog);
router.post("/whatsapp-chat-logs", MonitoringController.getWhatsappChatLogs);

router.post("/add-whatsapp-call-logs", MonitoringController.addWhatsappCallLog);
router.post("/whatsapp-call-logs", MonitoringController.getWhatsappCallLogs);

router.get("/users", MonitoringController.getUsers);
router.post("/assign-manager", MonitoringController.assignManager);

// Device Health Routes (JWT authenticated)
router.post(
  "/device-health/refresh-token",
  DeviceHealthController.refreshToken,
);
router.post(
  "/device-health/heartbeat",
  authenticateJwt,
  DeviceHealthController.recordHeartbeat,
);
router.get(
  "/device-health/status",
  authenticateJwt,
  DeviceHealthController.getDeviceHealthStatus,
);

module.exports = router;
