import { createRemoteJWKSet, jwtVerify } from "jose";
import { ZodError } from "zod";
import { col } from "./db.js";
import { HttpError, toId } from "./utils.js";

let jwks;
const getJwks = () => {
  if (!process.env.AUTH_URL) throw new Error("AUTH_URL is not set");
  jwks ??= createRemoteJWKSet(new URL(`${process.env.AUTH_URL.replace(/\/$/, "")}/api/auth/jwks`));
  return jwks;
};

/**
 * Verifies the Better Auth JWT (signature + expiry via the client app's JWKS),
 * then loads the user from MongoDB so role / blocked state are never trusted from the token.
 */
export async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) throw new HttpError(401, "Authentication required");

    let payload;
    try {
      ({ payload } = await jwtVerify(header.slice(7), getJwks()));
    } catch (err) {
      if (typeof err?.code === "string" && err.code.startsWith("ERR_J")) {
        throw new HttpError(401, err.code === "ERR_JWT_EXPIRED" ? "Session expired. Please sign in again." : "Invalid token");
      }
      throw err;
    }

    const _id = toId(String(payload.sub ?? payload.id ?? ""));
    if (!_id) throw new HttpError(401, "Invalid token");
    const user = await col("user").findOne({ _id });
    if (!user) throw new HttpError(401, "Account not found");
    if (user.isBlocked) throw new HttpError(403, "Your account has been blocked. Contact support.", "BLOCKED");

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export const requireRole =
  (...roles) =>
  (req, res, next) =>
    roles.includes(req.user?.role) ? next() : next(new HttpError(403, "You do not have permission to perform this action"));

export const notFound = (req, res) => res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    const field = issue?.path?.join(".");
    return res.status(400).json({
      message: issue ? `${field ? field + ": " : ""}${issue.message}` : "Invalid request data",
      errors: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
  }
  if (err?.type?.startsWith?.("Stripe")) {
    console.error("Stripe error:", err.message);
    return res.status(502).json({ message: "The payment provider returned an error. Please try again." });
  }
  const status = Number.isInteger(err?.status) && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    message: status === 500 && process.env.NODE_ENV === "production" ? "Something went wrong on the server" : err.message,
    ...(err.appCode ? { code: err.appCode } : {}),
  });
}
