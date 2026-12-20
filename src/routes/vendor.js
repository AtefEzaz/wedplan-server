import { Router } from "express";
import { z } from "zod";
import { col } from "../db.js";
import { authenticate, requireRole } from "../middleware.js";
import {
  CATEGORIES, FREE_LIMIT, HttpError, activeServiceCount, asyncHandler, idOr400, isPremium, paginate,
} from "../utils.js";

const router = Router();
router.use(authenticate, requireRole("vendor"));

const serviceSchema = z.object({
  serviceName: z.string().trim().min(3, "Service name must be at least 3 characters").max(100),
  category: z.enum(CATEGORIES, { message: "Choose a valid category" }),
  description: z.string().trim().min(20, "Description must be at least 20 characters").max(2000),
  price: z.coerce.number({ message: "Price must be a number" }).positive("Price must be greater than 0").max(10_000_000),
  location: z.string().trim().min(2, "Location is required").max(100),
  images: z.array(z.string().url("Invalid image URL")).min(1, "Upload at least one image").max(5),
});

const limitError = () =>
  new HttpError(403, `Free vendors can keep ${FREE_LIMIT} active services. Upgrade to Premium for unlimited services.`, "PLAN_LIMIT");

async function ownedService(req) {
  const _id = idOr400(req.params.id, "service id");
  const service = await col("services").findOne({ _id });
  if (!service) throw new HttpError(404, "Service not found");
  if (!service.vendorId.equals(req.user._id)) throw new HttpError(403, "You can only manage your own services");
  return service;
}

router.get(
  "/stats",
  asyncHandler(async (req, res) => {
    const vendorId = req.user._id;
    const [totalServices, activeServices, pendingRequests, acceptedBookings] = await Promise.all([
      col("services").countDocuments({ vendorId }),
      col("services").countDocuments({ vendorId, status: "approved", isActive: true }),
      col("bookings").countDocuments({ vendorId, status: "pending" }),
      col("bookings").countDocuments({ vendorId, status: "accepted" }),
    ]);
    res.json({
      totalServices, activeServices, pendingRequests, acceptedBookings,
      plan: isPremium(req.user) ? "premium" : "free",
      slotsUsed: await activeServiceCount(vendorId),
      freeLimit: FREE_LIMIT,
    });
  })
);

router.get(
  "/services",
  asyncHandler(async (req, res) => {
    res.json(await col("services").find({ vendorId: req.user._id }).sort({ createdAt: -1 }).toArray());
  })
);

router.get(
  "/services/:id",
  asyncHandler(async (req, res) => res.json(await ownedService(req)))
);

router.post(
  "/services",
  asyncHandler(async (req, res) => {
    const data = serviceSchema.parse(req.body);
    if (!isPremium(req.user) && (await activeServiceCount(req.user._id)) >= FREE_LIMIT) throw limitError();
    const doc = { ...data, vendorId: req.user._id, status: "pending", isActive: true, createdAt: new Date(), updatedAt: new Date() };
    const { insertedId } = await col("services").insertOne(doc);
    res.status(201).json({ ...doc, _id: insertedId });
  })
);

router.patch(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const service = await ownedService(req);
    const data = serviceSchema.parse(req.body);
    const update = { ...data, updatedAt: new Date() };
    // Editing a rejected service resubmits it for review
    if (service.status === "rejected") {
      if (service.isActive && !isPremium(req.user) && (await activeServiceCount(req.user._id, service._id)) >= FREE_LIMIT) throw limitError();
      update.status = "pending";
    }
    await col("services").updateOne({ _id: service._id }, { $set: update });
    res.json({ ...service, ...update });
  })
);

router.patch(
  "/services/:id/availability",
  asyncHandler(async (req, res) => {
    const service = await ownedService(req);
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    if (isActive && service.status !== "rejected" && !isPremium(req.user) && (await activeServiceCount(req.user._id, service._id)) >= FREE_LIMIT) {
      throw limitError();
    }
    await col("services").updateOne({ _id: service._id }, { $set: { isActive, updatedAt: new Date() } });
    res.json({ ...service, isActive });
  })
);

router.delete(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const service = await ownedService(req);
    await col("services").deleteOne({ _id: service._id });
    await col("bookings").updateMany(
      { serviceId: service._id, status: "pending" },
      { $set: { status: "cancelled", updatedAt: new Date() }, $unset: { activeKey: "" } }
    );
    res.json({ message: "Service deleted" });
  })
);

router.get(
  "/bookings",
  asyncHandler(async (req, res) => {
    const filter = { vendorId: req.user._id };
    if (["pending", "accepted", "rejected", "cancelled"].includes(req.query.status)) filter.status = req.query.status;
    const items = await col("bookings")
      .aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        {
          $lookup: {
            from: "user", localField: "customerId", foreignField: "_id", as: "customer",
            pipeline: [{ $project: { name: 1, email: 1, image: 1 } }],
          },
        },
        { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
      ])
      .toArray();
    res.json(items);
  })
);

router.patch(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "booking id");
    const { status } = z.object({ status: z.enum(["accepted", "rejected"], { message: "Status must be accepted or rejected" }) }).parse(req.body);
    const booking = await col("bookings").findOne({ _id });
    if (!booking) throw new HttpError(404, "Booking request not found");
    if (!booking.vendorId.equals(req.user._id)) throw new HttpError(403, "This booking request belongs to another vendor");

    // Atomic: only a request that is still pending can be processed, exactly once
    const updated = await col("bookings").findOneAndUpdate(
      { _id, vendorId: req.user._id, status: "pending" },
      { $set: { status, respondedAt: new Date(), updatedAt: new Date() }, ...(status === "rejected" ? { $unset: { activeKey: "" } } : {}) },
      { returnDocument: "after" }
    );
    if (!updated) throw new HttpError(409, "Only pending requests can be accepted or rejected");
    res.json(updated);
  })
);

router.get(
  "/transactions",
  asyncHandler(async (req, res) => {
    res.json(await col("transactions").find({ vendorId: req.user._id }).sort({ createdAt: -1 }).limit(50).toArray());
  })
);

export default router;
