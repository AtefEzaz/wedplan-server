import { Router } from "express";
import { z } from "zod";
import { col } from "../db.js";
import { authenticate, requireRole } from "../middleware.js";
import {
  HttpError,
  PUBLIC_FILTER,
  asyncHandler,
  idOr400,
  shapeVendor,
} from "../utils.js";

const router = Router();
router.use(authenticate);

const bookingSchema = z.object({
  serviceId: z.string(),
  eventDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid event date"),
  eventLocation: z
    .string()
    .trim()
    .min(3, "Event location is required")
    .max(150),
  message: z.string().trim().max(1000).optional().default(""),
});

const detailStages = [
  {
    $lookup: {
      from: "user",
      localField: "vendorId",
      foreignField: "_id",
      as: "vendor",
      pipeline: [
        {
          $project: {
            name: 1,
            businessName: 1,
            image: 1,
            email: 1,
            subscriptionPlan: 1,
            subscriptionExpiresAt: 1,
          },
        },
      ],
    },
  },
  { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: "user",
      localField: "customerId",
      foreignField: "_id",
      as: "customer",
      pipeline: [{ $project: { name: 1, email: 1, image: 1 } }],
    },
  },
  { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
];
const shapeBooking = (b) => ({
  ...b,
  vendor: b.vendor ? { ...shapeVendor(b.vendor), email: b.vendor.email } : null,
});

router.post(
  "/bookings",
  asyncHandler(async (req, res) => {
    const data = bookingSchema.parse(req.body);
    const serviceId = idOr400(data.serviceId, "service id");

    const today = new Date().toISOString().slice(0, 10);
    if (data.eventDate <= today)
      throw new HttpError(400, "Event date must be in the future");

    const service = await col("services").findOne({
      _id: serviceId,
      ...PUBLIC_FILTER,
    });
    if (!service)
      throw new HttpError(404, "This service is not available for booking");

    if (service.vendorId.equals(req.user._id))
      throw new HttpError(403, "You cannot book your own service");
    if (req.user.role === "admin")
      throw new HttpError(
        403,
        "Admins cannot submit customer booking requests",
      );
    if (req.user.role !== "customer")
      throw new HttpError(
        403,
        "Only customer accounts can submit booking requests",
      );

    const doc = {
      serviceId,
      vendorId: service.vendorId,
      customerId: req.user._id,
      serviceName: service.serviceName,
      serviceImage: service.images?.[0],
      eventDate: new Date(`${data.eventDate}T00:00:00.000Z`),
      eventLocation: data.eventLocation,
      message: data.message,
      status: "pending",
      activeKey: `${req.user._id}:${serviceId}:${data.eventDate}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    try {
      const { insertedId } = await col("bookings").insertOne(doc);
      res.status(201).json({ ...doc, _id: insertedId });
    } catch (err) {
      if (err?.code === 11000)
        throw new HttpError(
          409,
          "You already have an active request for this service on that date",
        );
      throw err;
    }
  }),
);

router.get(
  "/customer/stats",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const rows = await col("bookings")
      .aggregate([
        { $match: { customerId: req.user._id } },
        { $group: { _id: "$status", n: { $sum: 1 } } },
      ])
      .toArray();
    const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
    res.json({
      total: rows.reduce((sum, r) => sum + r.n, 0),
      pending: by.pending || 0,
      accepted: by.accepted || 0,
      rejected: by.rejected || 0,
      cancelled: by.cancelled || 0,
    });
  }),
);

router.get(
  "/customer/bookings",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const items = await col("bookings")
      .aggregate([
        { $match: { customerId: req.user._id } },
        { $sort: { createdAt: -1 } },
        ...detailStages,
      ])
      .toArray();
    res.json(items.map(shapeBooking));
  }),
);

router.get(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "booking id");
    const [booking] = await col("bookings")
      .aggregate([{ $match: { _id } }, ...detailStages])
      .toArray();
    if (!booking) throw new HttpError(404, "Booking not found");
    const allowed =
      booking.customerId.equals(req.user._id) ||
      booking.vendorId.equals(req.user._id) ||
      req.user.role === "admin";
    if (!allowed)
      throw new HttpError(403, "You do not have access to this booking");
    res.json(shapeBooking(booking));
  }),
);

router.patch(
  "/bookings/:id/cancel",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "booking id");
    const booking = await col("bookings").findOne({ _id });
    if (!booking) throw new HttpError(404, "Booking not found");
    if (!booking.customerId.equals(req.user._id))
      throw new HttpError(403, "You can only cancel your own bookings");

    const updated = await col("bookings").findOneAndUpdate(
      { _id, customerId: req.user._id, status: "pending" },
      {
        $set: { status: "cancelled", updatedAt: new Date() },
        $unset: { activeKey: "" },
      },
      { returnDocument: "after" },
    );
    if (!updated)
      throw new HttpError(
        409,
        `A ${booking.status} booking cannot be cancelled`,
      );
    res.json(updated);
  }),
);

export default router;
