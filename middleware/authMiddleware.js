const jwt = require("jsonwebtoken");

function authenticateJwt(req, res, next) {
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

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Authorization Bearer token is empty",
    });
  }

  try {
    const decoded = jwt.verify(token, secret);
    const userId = Number(decoded?.user_id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        success: false,
        message: "Token does not contain a valid user_id",
      });
    }

    req.auth = { user_id: userId };
    return next();
  } catch (err) {
    const message =
      err.name === "TokenExpiredError"
        ? "Authorization token has expired"
        : "Invalid authorization token";
    return res.status(401).json({
      success: false,
      message,
    });
  }
}

module.exports = { authenticateJwt };
