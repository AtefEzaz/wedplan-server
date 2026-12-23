import { Router } from "express";
import { z } from "zod";
import { col } from "../db.js";
import { authenticate, requireRole } from "../middleware.js";
import {
  CATEGORIES,
  HttpError,
  asyncHandler,
  escapeRegex,
  idOr400,
  paginate,
  shapeVendor,
  vendorStages,
} from "../utils.js";

const router = Router();
router.use(authenticate, requireRole("admin"));

router.get(
  "/stats",
  asyncHandler(async (req, res) => {
    const [
      totalUsers,
      totalVendors,
      totalCustomers,
      totalServices,
      pendingServices,
      totalTransactions,
      revenue,
    ] = await Promise.all([
      col("user").countDocuments({}),
      col("user").countDocuments({ role: "vendor" }),
      col("user").countDocuments({ role: "customer" }),
      col("services").countDocuments({}),
      col("services").countDocuments({ status: "pending" }),
      col("transactions").countDocuments({}),
      col("transactions")
        .aggregate([
          { $match: { status: "paid" } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ])
        .toArray(),
    ]);
    res.json({
      totalUsers,
      totalVendors,
      totalCustomers,
      totalServices,
      pendingServices,
      totalTransactions,
      revenue: revenue[0]?.total || 0,
    });
  }),
);

router.get(
  "/users",
  asyncHandler(async (req, res) => {
    const { search, role } = req.query;
    const { page, limit, skip } = paginate(req.query, 10, 50);
    const filter = {};
    if (typeof search === "string" && search.trim()) {
      const rx = new RegExp(escapeRegex(search.trim().slice(0, 60)), "i");
      filter.$or = [{ name: rx }, { email: rx }];
    }
    if (["admin", "vendor", "customer"].includes(role)) filter.role = role;
    const [items, total] = await Promise.all([
      col("user")
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      col("user").countDocuments(filter),
    ]);
    res.json({
      items,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  }),
);

router.get(
  "/users/:id",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "user id");
    const user = await col("user").findOne({ _id });
    if (!user) throw new HttpError(404, "User not found");
    const [services, bookings] = await Promise.all([
      user.role === "vendor"
        ? col("services").countDocuments({ vendorId: _id })
        : 0,
      col("bookings").countDocuments(
        user.role === "vendor" ? { vendorId: _id } : { customerId: _id },
      ),
    ]);
    res.json({ ...user, stats: { services, bookings } });
  }),
);

router.patch(
  "/users/:id/block",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "user id");
    const { isBlocked } = z.object({ isBlocked: z.boolean() }).parse(req.body);
    const user = await col("user").findOne({ _id });
    if (!user) throw new HttpError(404, "User not found");
    if (user._id.equals(req.user._id))
      throw new HttpError(400, "You cannot block your own account");
    if (user.role === "admin")
      throw new HttpError(403, "Admin accounts cannot be blocked");

    await col("user").updateOne(
      { _id },
      { $set: { isBlocked, updatedAt: new Date() } },
    );
    // Kick active sessions so a blocked user is signed out immediately
    if (isBlocked)
      await col("session").deleteMany({
        userId: { $in: [_id, _id.toString()] },
      });
    res.json({ ...user, isBlocked });
  }),
);

router.get(
  "/services",
  asyncHandler(async (req, res) => {
    const { search, status, category } = req.query;
    const { page, limit, skip } = paginate(req.query, 10, 50);
    const filter = {};
    if (typeof search === "string" && search.trim())
      filter.serviceName = new RegExp(
        escapeRegex(search.trim().slice(0, 60)),
        "i",
      );
    if (["pending", "approved", "rejected"].includes(status))
      filter.status = status;
    if (CATEGORIES.includes(category)) filter.category = category;
    const [items, total] = await Promise.all([
      col("services")
        .aggregate([
          { $match: filter },
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          ...vendorStages,
        ])
        .toArray(),
      col("services").countDocuments(filter),
    ]);
    res.json({
      items: items.map((s) => ({ ...s, vendor: shapeVendor(s.vendor) })),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  }),
);

router.patch(
  "/services/:id/status",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "service id");
    const { status } = z
      .object({ status: z.enum(["pending", "approved", "rejected"]) })
      .parse(req.body);
    const service = await col("services").findOneAndUpdate(
      { _id },
      { $set: { status, reviewedAt: new Date(), updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!service) throw new HttpError(404, "Service not found");
    res.json(service);
  }),
);

router.delete(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "service id");
    const { deletedCount } = await col("services").deleteOne({ _id });
    if (!deletedCount) throw new HttpError(404, "Service not found");
    await col("bookings").updateMany(
      { serviceId: _id, status: "pending" },
      {
        $set: { status: "cancelled", updatedAt: new Date() },
        $unset: { activeKey: "" },
      },
    );
    res.json({ message: "Service deleted" });
  }),
);

// Read-only on purpose: there is no endpoint that can create or edit a payment record.
router.get(
  "/transactions",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = paginate(req.query, 10, 50);
    const [items, total] = await Promise.all([
      col("transactions")
        .aggregate([
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: "user",
              localField: "vendorId",
              foreignField: "_id",
              as: "vendor",
              pipeline: [
                { $project: { name: 1, email: 1, businessName: 1, image: 1 } },
              ],
            },
          },
          { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
        ])
        .toArray(),
      col("transactions").countDocuments({}),
    ]);
    res.json({
      items,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  }),
);

export default router;
