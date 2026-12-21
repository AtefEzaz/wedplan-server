<div align="center">

# 💍 WedPlan — Server

**The secure REST API behind WedPlan: JWT-verified, role-based, with atomic bookings and Stripe subscription payments.**

[**Live API**](https://wedplan-server-woad.vercel.app/) · [**Live Site**](https://wedplan-client-seven-eosin.vercel.app/) · [Client Repository](https://github.com/your-username/wedplan-client)

</div>

---

## Overview

This is the **Express.js backend** for [WedPlan](https://wedplan-client-seven-eosin.vercel.app/), a wedding planning platform with customer, vendor and admin roles. It validates every request, enforces permissions on the server, manages the three business collections (`services`, `bookings`, `transactions`), and handles Stripe Checkout.

## Links

|                   |                                                   |
| ----------------- | ------------------------------------------------- |
| Live API          | https://wedplan-server-woad.vercel.app/           |
| Health check      | https://wedplan-server-woad.vercel.app/api/health |
| Live website      | https://wedplan-client-seven-eosin.vercel.app/    |
| Client repository | https://github.com/your-username/wedplan-client   |
| Server repository | https://github.com/your-username/wedplan-server   |

## Important features

**Security**

- **JWT verification middleware** — checks the signature and expiry of the Better Auth token through the client's JWKS endpoint; returns `401` for missing, invalid or expired tokens
- **Role middleware** (admin, vendor, customer) — returns `403` for forbidden access
- Role and blocked state are always **re-read from MongoDB**, never trusted from the token or the request body
- **Ownership checks** on every update and delete
- Request validation with **Zod**, plus Helmet, a CORS allow-list and rate limiting
- Central error handling with consistent JSON responses

**Business rules**

- Only **approved and active** services are public
- Free vendors can keep **3 active services**; Premium vendors are unlimited
- Booking requests move **pending → accepted / rejected / cancelled exactly once** using atomic updates
- A unique index prevents **duplicate active requests** for the same customer, service and date
- Vendors cannot book their own services, and admins cannot submit bookings
- Blocking a user also removes their sessions

**Payments**

- Stripe Checkout (subscription mode, test mode) created only for the authenticated vendor
- Premium is granted only after the payment is **verified with Stripe** (signed webhook events, plus a server-side session check)
- Handles renewals, failed payments, cancellation and expiry, and pauses extra services on downgrade
- Transactions are **read-only** for admins; no endpoint can mark a payment as successful by hand

## Technology stack

| Layer      | Technology                                        |
| ---------- | ------------------------------------------------- |
| Runtime    | Node.js 20+                                       |
| Framework  | Express.js                                        |
| Database   | MongoDB (native driver)                           |
| Auth       | JWT verification with `jose` and Better Auth JWKS |
| Payments   | Stripe                                            |
| Validation | Zod                                               |
| Hardening  | Helmet, CORS, express-rate-limit                  |

## Project structure

```
index.js                  app setup, middleware order, Stripe raw-body webhook
src/
  db.js                   cached MongoDB connection and indexes
  middleware.js           authenticate, requireRole, error handling
  utils.js                shared helpers, plan limits, categories
  routes/
    public.js             services, categories, locations, plans
    me.js                 current user
    bookings.js           create / list / cancel bookings
    vendor.js             vendor services, bookings, stats
    admin.js              users, services, transactions, stats
    payments.js           checkout, verify, cancel, webhook
scripts/seed.js           creates the admin account and demo data
```

## Getting started

### Prerequisites

- Node.js 20 or newer
- A MongoDB Atlas database (the same one the client uses)
- A Stripe account in **test mode**
- The [WedPlan client](https://github.com/your-username/wedplan-client) running locally

### Installation

```bash
git clone https://github.com/your-username/wedplan-server.git
cd wedplan-server
npm install
cp .env.example .env
npm run dev
```

The API runs at **http://localhost:5000**. Check `http://localhost:5000/api/health`.

### Environment variables

Create `.env` from `.env.example`:

| Variable                                      | Description                                                                               |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `PORT`                                        | Server port (default `5000`)                                                              |
| `NODE_ENV`                                    | `development` or `production`                                                             |
| `CLIENT_URL`                                  | Allowed browser origin(s), comma separated, e.g. `http://localhost:3000`                  |
| `AUTH_URL`                                    | URL of the Next.js app that runs Better Auth (JWKS source)                                |
| `MONGODB_URI`                                 | MongoDB connection string (same database as the client)                                   |
| `MONGODB_DB`                                  | Database name, e.g. `wedplan`                                                             |
| `STRIPE_SECRET_KEY`                           | Stripe secret key (`sk_test_...`)                                                         |
| `STRIPE_WEBHOOK_SECRET`                       | Stripe webhook signing secret (`whsec_...`)                                               |
| `PREMIUM_PRICE_USD`                           | Monthly Premium price (default `19`)                                                      |
| `PAYMENT_MODE`                                | Optional. `mock` shows a fake card form for local development only; ignored in production |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Used only by `npm run seed`                                                               |

Never commit `.env`. It is listed in `.gitignore`.

### Seed the admin account and demo data

Start the **client** first, because Better Auth creates and hashes the passwords. Then run:

```bash
npm run seed
```

This creates the admin from your `.env`, a demo vendor, a demo customer and eight approved demo services. Admin access can only be assigned this way, never through public registration.

### Stripe webhook

```bash
stripe listen --forward-to localhost:5000/api/payments/webhook
```

Copy the printed `whsec_...` value into `STRIPE_WEBHOOK_SECRET`. For the live site, add this endpoint in the Stripe dashboard:

```
https://wedplan-server-woad.vercel.app/api/payments/webhook
```

Select these events:
`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`.

## API reference

All protected routes need `Authorization: Bearer <JWT>`.

### Public

| Method | Route               | Description                                                                                                                    |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/services`     | List approved services. Query: `search`, `category`, `location`, `sort` (`newest`, `price_asc`, `price_desc`), `page`, `limit` |
| GET    | `/api/services/:id` | Service details with vendor information                                                                                        |
| GET    | `/api/categories`   | Categories with service counts                                                                                                 |
| GET    | `/api/locations`    | Locations with approved services                                                                                               |
| GET    | `/api/plans`        | Plan limits and Premium price                                                                                                  |

### Authenticated

| Method | Route                      | Role                   | Description                         |
| ------ | -------------------------- | ---------------------- | ----------------------------------- |
| GET    | `/api/me`                  | any                    | Current user and subscription state |
| POST   | `/api/bookings`            | customer               | Submit a booking request            |
| GET    | `/api/bookings/:id`        | owner / vendor / admin | Booking details                     |
| PATCH  | `/api/bookings/:id/cancel` | customer               | Cancel a pending booking            |
| GET    | `/api/customer/stats`      | customer               | Booking statistics                  |
| GET    | `/api/customer/bookings`   | customer               | The customer's bookings             |

### Vendor

| Method               | Route                                   | Description                           |
| -------------------- | --------------------------------------- | ------------------------------------- |
| GET                  | `/api/vendor/stats`                     | Dashboard statistics                  |
| GET / POST           | `/api/vendor/services`                  | List or create services               |
| GET / PATCH / DELETE | `/api/vendor/services/:id`              | Read, update or delete a service      |
| PATCH                | `/api/vendor/services/:id/availability` | Pause or resume a service             |
| GET                  | `/api/vendor/bookings`                  | Booking requests (filter by `status`) |
| PATCH                | `/api/vendor/bookings/:id`              | Accept or reject a pending request    |
| GET                  | `/api/vendor/transactions`              | Payment history                       |

### Admin

| Method | Route                            | Description                        |
| ------ | -------------------------------- | ---------------------------------- |
| GET    | `/api/admin/stats`               | Platform statistics                |
| GET    | `/api/admin/users`               | Search and filter users            |
| GET    | `/api/admin/users/:id`           | User details                       |
| PATCH  | `/api/admin/users/:id/block`     | Block or unblock a user            |
| GET    | `/api/admin/services`            | Search and filter all services     |
| PATCH  | `/api/admin/services/:id/status` | Approve, reject or reset a service |
| DELETE | `/api/admin/services/:id`        | Delete a service                   |
| GET    | `/api/admin/transactions`        | Read-only payment records          |

### Payments

| Method | Route                       | Description                                               |
| ------ | --------------------------- | --------------------------------------------------------- |
| POST   | `/api/payments/checkout`    | Create a Stripe Checkout Session for the signed-in vendor |
| POST   | `/api/payments/verify`      | Confirm a paid session directly with Stripe               |
| GET    | `/api/payments/session/:id` | Read-only session status for the success page             |
| POST   | `/api/payments/cancel`      | Cancel Premium at the end of the billing period           |
| POST   | `/api/payments/webhook`     | Stripe webhook (signature verified, raw body)             |

## Data model

| Collection           | Key fields                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `user` (Better Auth) | `name`, `email`, `image`, `role`, `isBlocked`, `businessName`, `subscriptionPlan`, `subscriptionExpiresAt`             |
| `services`           | `vendorId`, `serviceName`, `category`, `description`, `price`, `location`, `images`, `status`, `isActive`, `createdAt` |
| `bookings`           | `serviceId`, `vendorId`, `customerId`, `eventDate`, `eventLocation`, `message`, `status`, `createdAt`                  |
| `transactions`       | `vendorId`, `plan`, `amount`, `currency`, `stripeSessionId`, `stripeSubscriptionId`, `status`, `createdAt`             |

## Deployment (Vercel)

1. Import the repository. `vercel.json` routes every request to `index.js`.
2. Add the environment variables above with your live URLs for `CLIENT_URL` and `AUTH_URL`.
3. In MongoDB Atlas, allow network access from `0.0.0.0/0`.
4. Add the live webhook endpoint in Stripe and set `STRIPE_WEBHOOK_SECRET`.
5. Redeploy after changing any environment variable.

## Test the payment flow

Stripe runs in **test mode**. Sign in as a vendor, open Subscription, click **Upgrade to Premium**, and pay with `4242 4242 4242 4242`, any future expiry date and any CVC. Use `4000 0000 0000 0002` to simulate a declined card.

## Author

**Atef Akbar Ezaz** — Junior Full-Stack Developer
Portfolio: https://atef-akbar-ezaz.vercel.app
