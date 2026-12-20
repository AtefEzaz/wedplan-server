import { ObjectId } from "mongodb";
import { col } from "./db.js";

export const CATEGORIES = [
  "Photography & Videography",
  "Wedding Venues",
  "Decoration & Florist",
  "Catering Services",
  "Makeup & Styling",
  "Wedding Fashion",
];
export const FREE_LIMIT = 3;
export const PREMIUM_PRICE = Number(process.env.PREMIUM_PRICE_USD || 19);
const GRACE_MS = 24 * 60 * 60 * 1000; // allow Stripe renewal webhooks to land after period end

export class HttpError extends Error {
  constructor(status, message, appCode) {
    super(message);
    this.status = status;
    this.appCode = appCode;
  }
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const toId = (value) => (typeof value === "string" && /^[a-f\d]{24}$/i.test(value) ? new ObjectId(value) : null);

export function idOr400(value, label = "id") {
  const id = toId(value);
  if (!id) throw new HttpError(400, `Invalid ${label}`);
  return id;
}

export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function paginate(query, defaultLimit = 10, maxLimit = 50) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export const isPremium = (user) =>
  user?.subscriptionPlan === "premium" &&
  !!user.subscriptionExpiresAt &&
  new Date(user.subscriptionExpiresAt).getTime() + GRACE_MS > Date.now();

export const PUBLIC_FILTER = { status: "approved", isActive: true };

export const vendorStages = [
  {
    $lookup: {
      from: "user",
      localField: "vendorId",
      foreignField: "_id",
      as: "vendor",
      pipeline: [{ $project: { name: 1, businessName: 1, image: 1, subscriptionPlan: 1, subscriptionExpiresAt: 1 } }],
    },
  },
  { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
];

export const shapeVendor = (v) =>
  v ? { _id: v._id, name: v.name, businessName: v.businessName, image: v.image, isPremium: isPremium(v) } : null;

export const shapeService = (s) => ({ ...s, vendor: shapeVendor(s.vendor) });

/** Services that count against the free plan limit. */
export const activeServiceCount = (vendorId, excludeId) =>
  col("services").countDocuments({
    vendorId,
    isActive: true,
    status: { $in: ["pending", "approved"] },
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });

/** After a downgrade keep the oldest FREE_LIMIT services active and pause the rest. */
export async function enforceFreeLimit(vendorId) {
  const active = await col("services")
    .find({ vendorId, isActive: true, status: { $in: ["pending", "approved"] } }, { projection: { _id: 1 } })
    .sort({ createdAt: 1 })
    .toArray();
  const extra = active.slice(FREE_LIMIT).map((s) => s._id);
  if (extra.length) await col("services").updateMany({ _id: { $in: extra } }, { $set: { isActive: false } });
}
