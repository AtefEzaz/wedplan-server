import { Router } from "express";
import { randomBytes } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { col } from "../db.js";
import { authenticate, requireRole } from "../middleware.js";
import {
  HttpError,
  PREMIUM_PRICE,
  asyncHandler,
  enforceFreeLimit,
  isPremium,
  toId,
} from "../utils.js";

const router = Router();
let stripeClient;
const stripe = () =>
  (stripeClient ??= new Stripe(process.env.STRIPE_SECRET_KEY));
// Local-development shortcut: PAYMENT_MODE=mock shows a fake card form instead of Stripe.
// It is hard-disabled when NODE_ENV=production, so a deployed site can never grant free Premium.
const isMock = () =>
  process.env.PAYMENT_MODE === "mock" && process.env.NODE_ENV !== "production";
const mockSessions = new Map();
const clientUrl = () =>
  (process.env.CLIENT_URL || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");

// ---------- Create Checkout Session (vendor only, always for the authenticated vendor) ----------
router.post(
  "/checkout",
  authenticate,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    if (isPremium(req.user))
      throw new HttpError(409, "Your Premium plan is already active");
    const vendorId = String(req.user._id);
    if (isMock()) {
      const id = `cs_mock_${randomBytes(12).toString("hex")}`;
      mockSessions.set(id, { vendorId });
      return res.json({ url: `${clientUrl()}/payment/mock?session_id=${id}` });
    }
    const session = await stripe().checkout.sessions.create({
      mode: "subscription",
      customer_email: req.user.email,
      client_reference_id: vendorId,
      metadata: { vendorId, plan: "premium" },
      subscription_data: { metadata: { vendorId, plan: "premium" } },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: Math.round(PREMIUM_PRICE * 100),
            recurring: { interval: "month" },
            product_data: {
              name: "WedPlan Premium Vendor",
              description: "Unlimited services, Premium badge and promotion",
            },
          },
        },
      ],
      success_url: `${clientUrl()}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl()}/payment/cancel`,
    });
    res.json({ url: session.url });
  }),
);

// Read-only helper for the success page. It never activates anything — only the webhook does.
router.get(
  "/session/:id",
  authenticate,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    if (!/^cs_[A-Za-z0-9_]+$/.test(req.params.id))
      throw new HttpError(400, "Invalid session id");
    if (req.params.id.startsWith("cs_mock_")) {
      if (!isMock()) throw new HttpError(404, "Not found");
      const tx = await col("transactions").findOne({
        stripeSessionId: req.params.id,
        vendorId: req.user._id,
      });
      return res.json({
        status: tx ? "complete" : "open",
        paymentStatus: tx?.status === "paid" ? "paid" : "unpaid",
        amount: tx?.amount ?? PREMIUM_PRICE,
        currency: "usd",
        premiumActive: isPremium(req.user),
      });
    }
    const session = await stripe().checkout.sessions.retrieve(req.params.id);
    if (session.client_reference_id !== String(req.user._id))
      throw new HttpError(403, "This payment does not belong to you");
    res.json({
      status: session.status,
      paymentStatus: session.payment_status,
      amount: (session.amount_total || 0) / 100,
      currency: session.currency,
      premiumActive: isPremium(req.user),
    });
  }),
);

// Fake card payment (development only). 4242 4242 4242 4242 succeeds, 4000 0000 0000 0002 is declined.
router.post(
  "/mock/complete",
  authenticate,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    if (!isMock()) throw new HttpError(404, "Not found");
    const { sessionId, cardNumber } = z
      .object({ sessionId: z.string(), cardNumber: z.string() })
      .parse(req.body);
    const session = mockSessions.get(sessionId);
    if (!session)
      throw new HttpError(
        404,
        "This checkout session has expired. Start the upgrade again.",
      );
    if (session.vendorId !== String(req.user._id))
      throw new HttpError(
        403,
        "This checkout session belongs to another vendor",
      );

    const digits = cardNumber.replace(/\D/g, "");
    const base = {
      vendorId: req.user._id,
      plan: "premium",
      amount: PREMIUM_PRICE,
      currency: "usd",
    };
    if (digits === "4000000000000002") {
      await recordTransaction(
        "stripeSessionId",
        `${sessionId}_f${Date.now()}`,
        { ...base, status: "failed" },
      );
      throw new HttpError(402, "Your card was declined (test card)");
    }
    if (digits !== "4242424242424242")
      throw new HttpError(400, "Use the test card 4242 4242 4242 4242");

    const sub = {
      id: `sub_mock_${randomBytes(8).toString("hex")}`,
      current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
    };
    await recordTransaction("stripeSessionId", sessionId, {
      ...base,
      stripeSubscriptionId: sub.id,
      status: "paid",
    });
    await activatePremium(req.user._id, sub);
    mockSessions.delete(sessionId);
    res.json({ ok: true });
  }),
);

// Works with only STRIPE_SECRET_KEY: the server asks Stripe itself whether the session was paid.
// The browser redirect alone never activates Premium - the result comes from Stripe's API.
router.post(
  "/verify",
  authenticate,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    const { sessionId } = z
      .object({
        sessionId: z.string().regex(/^cs_[A-Za-z0-9_]+$/, "Invalid session id"),
      })
      .parse(req.body);
    const session = await stripe().checkout.sessions.retrieve(sessionId);
    if (session.client_reference_id !== String(req.user._id))
      throw new HttpError(403, "This payment does not belong to you");
    const activated = await fulfillCheckout(session);
    if (!activated) {
      console.warn("[verify] not activated:", {
        mode: session.mode,
        payment_status: session.payment_status,
        status: session.status,
        vendorId: session.metadata?.vendorId,
      });
      throw new HttpError(
        409,
        `Stripe reports this session as "${session.payment_status}" (mode: ${session.mode}). Premium was not activated.`,
      );
    }
    res.json({ activated });
  }),
);

router.post(
  "/cancel",
  authenticate,
  requireRole("vendor"),
  asyncHandler(async (req, res) => {
    const subId = req.user.stripeSubscriptionId;
    if (!isPremium(req.user) || !subId)
      throw new HttpError(
        400,
        "You do not have an active Premium subscription",
      );
    if (!subId.startsWith("sub_mock_"))
      await stripe().subscriptions.update(subId, {
        cancel_at_period_end: true,
      });
    await col("user").updateOne(
      { _id: req.user._id },
      { $set: { subscriptionCancelAtPeriodEnd: true } },
    );
    res.json({
      message: "Premium will end at the close of the current billing period",
    });
  }),
);

// ---------- Webhook (raw body — mounted in index.js BEFORE express.json) ----------
const periodEnd = (sub) => {
  const seconds =
    sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return seconds
    ? new Date(seconds * 1000)
    : new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
};
const invoiceSubscriptionId = (inv) => {
  const s = inv.subscription ?? inv.parent?.subscription_details?.subscription;
  return typeof s === "string" ? s : s?.id;
};

async function recordTransaction(key, value, doc) {
  await col("transactions").updateOne(
    { [key]: value },
    { $setOnInsert: { ...doc, createdAt: new Date() } },
    { upsert: true },
  );
}

async function activatePremium(vendorId, sub) {
  await col("user").updateOne(
    { _id: vendorId },
    {
      $set: {
        subscriptionPlan: "premium",
        subscriptionExpiresAt: periodEnd(sub),
        stripeSubscriptionId: sub.id,
        subscriptionCancelAtPeriodEnd: !!sub.cancel_at_period_end,
      },
    },
  );
}

/** Shared by the webhook and the /verify endpoint. Idempotent: safe to run more than once for the same session. */
async function fulfillCheckout(session) {
  if (session.mode !== "subscription" || session.payment_status !== "paid")
    return false;
  const vendorId = toId(session.metadata?.vendorId);
  if (!vendorId || session.client_reference_id !== String(vendorId))
    return false;
  const subId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id;
  const sub = await stripe().subscriptions.retrieve(subId);
  await recordTransaction("stripeSessionId", session.id, {
    vendorId,
    plan: "premium",
    amount: (session.amount_total || 0) / 100,
    currency: session.currency || "usd",
    stripeSubscriptionId: sub.id,
    status: "paid",
  });
  await activatePremium(vendorId, sub);
  return true;
}

async function processEvent(event) {
  const obj = event.data.object;
  switch (event.type) {
    case "checkout.session.completed": {
      await fulfillCheckout(obj);
      break;
    }
    case "invoice.paid": {
      if (obj.billing_reason === "subscription_create") return; // handled by checkout.session.completed
      const subId = invoiceSubscriptionId(obj);
      if (!subId) return;
      const sub = await stripe().subscriptions.retrieve(subId);
      const vendorId = toId(sub.metadata?.vendorId);
      if (!vendorId) return;
      await recordTransaction("stripeInvoiceId", obj.id, {
        vendorId,
        plan: "premium",
        amount: (obj.amount_paid || 0) / 100,
        currency: obj.currency || "usd",
        stripeSubscriptionId: sub.id,
        status: "paid",
      });
      await activatePremium(vendorId, sub);
      break;
    }
    case "invoice.payment_failed": {
      const subId = invoiceSubscriptionId(obj);
      if (!subId) return;
      const sub = await stripe().subscriptions.retrieve(subId);
      const vendorId = toId(sub.metadata?.vendorId);
      if (!vendorId) return;
      await recordTransaction("stripeInvoiceId", obj.id, {
        vendorId,
        plan: "premium",
        amount: (obj.amount_due || 0) / 100,
        currency: obj.currency || "usd",
        stripeSubscriptionId: sub.id,
        status: "failed",
      });
      break;
    }
    case "customer.subscription.updated": {
      const vendorId = toId(obj.metadata?.vendorId);
      if (!vendorId) return;
      if (["active", "trialing"].includes(obj.status))
        await activatePremium(vendorId, obj);
      break;
    }
    case "customer.subscription.deleted": {
      const vendorId = toId(obj.metadata?.vendorId);
      if (!vendorId) return;
      await col("user").updateOne(
        { _id: new ObjectId(vendorId), stripeSubscriptionId: obj.id },
        {
          $set: {
            subscriptionPlan: "free",
            subscriptionExpiresAt: null,
            subscriptionCancelAtPeriodEnd: false,
          },
        },
      );
      await enforceFreeLimit(vendorId);
      break;
    }
    default:
      break;
  }
}

export async function webhookHandler(req, res) {
  let event;
  try {
    event = stripe().webhooks.constructEvent(
      req.body,
      req.headers["stripe-signature"],
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (err) {
    return res
      .status(400)
      .send(`Webhook signature verification failed: ${err.message}`);
  }
  try {
    await processEvent(event);
    res.json({ received: true });
  } catch (err) {
    console.error("Webhook processing failed:", event.type, err);
    res.status(500).json({ message: "Webhook handler failed" }); // Stripe will retry
  }
}

export default router;
