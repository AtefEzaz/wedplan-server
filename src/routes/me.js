import { Router } from "express";
import { authenticate } from "../middleware.js";
import { col } from "../db.js";
import { asyncHandler, enforceFreeLimit, isPremium } from "../utils.js";

const router = Router();

router.get(
  "/me",
  authenticate,
  asyncHandler(async (req, res) => {
    let user = req.user;
    // Lazy expiry: a lapsed premium plan falls back to free
    if (user.subscriptionPlan === "premium" && !isPremium(user)) {
      await col("user").updateOne(
        { _id: user._id },
        {
          $set: {
            subscriptionPlan: "free",
            subscriptionExpiresAt: null,
            subscriptionCancelAtPeriodEnd: false,
          },
        },
      );
      await enforceFreeLimit(user._id);
      user = {
        ...user,
        subscriptionPlan: "free",
        subscriptionExpiresAt: null,
        subscriptionCancelAtPeriodEnd: false,
      };
    }
    res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      image: user.image,
      role: user.role,
      businessName: user.businessName,
      subscriptionPlan: user.subscriptionPlan || "free",
      subscriptionExpiresAt: user.subscriptionExpiresAt || null,
      subscriptionCancelAtPeriodEnd: !!user.subscriptionCancelAtPeriodEnd,
      isPremium: isPremium(user),
    });
  }),
);

export default router;
