# WedPlan — Server

Express.js REST API for WedPlan. It verifies the JWT issued by Better Auth (via the client app's JWKS endpoint), enforces roles and ownership on every protected route, and handles Stripe Checkout and webhooks.

- **Live API:** https://your-wedplan-api.vercel.app
- **Client repository:** https://github.com/your-username/wedplan-client
- **Server repository:** https://github.com/your-username/wedplan-server

## Important features

- JWT verification middleware (signature + expiry through `{AUTH_URL}/api/auth/jwks`) → 401 for missing / invalid / expired tokens
- Role middleware (admin, vendor, customer) → 403 for forbidden requests; role and blocked state are always re-read from MongoDB
- Ownership checks on every update / delete; zod validation on all inputs
- Atomic booking transitions (pending → accepted / rejected / cancelled exactly once) and a unique index that prevents duplicate active requests
- Free vendors limited to 3 active services; Premium is granted only from verified Stripe webhook events (`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated|deleted`)
- Read-only admin transaction API — payment records cannot be edited manually
- Helmet, CORS allow-list, rate limiting, central error handling

## Technology stack

Node.js · Express · MongoDB (native driver) · jose (JWT/JWKS) · Stripe · zod

## Installation

```bash
npm install
cp .env.example .env     # fill in the values
npm run dev              # http://localhost:5000
```

### Seed the admin account and demo data

Start the **client** first (Better Auth creates the passwords), then:

```bash
npm run seed
```

This creates the admin (`ADMIN_EMAIL` / `ADMIN_PASSWORD`), a demo vendor, a demo customer and 8 approved demo services.

### Stripe webhook (local)

```bash
stripe listen --forward-to localhost:5000/api/payments/webhook
```

Copy the printed `whsec_…` value into `STRIPE_WEBHOOK_SECRET`. In production add an endpoint `https://<api-domain>/api/payments/webhook` in the Stripe dashboard with the events listed above.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | Server port (default 5000) |
| `CLIENT_URL` | Allowed browser origin(s), comma separated |
| `AUTH_URL` | URL of the Next.js app running Better Auth (JWKS source) |
| `MONGODB_URI`, `MONGODB_DB` | MongoDB connection — same database as the client |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe test keys |
| `PREMIUM_PRICE_USD` | Monthly Premium price (default 19) |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Used only by `npm run seed` |

## API overview

| Area | Routes |
| --- | --- |
| Public | `GET /api/services`, `/api/services/:id`, `/api/categories`, `/api/locations`, `/api/plans` |
| Auth'd | `GET /api/me` |
| Customer | `POST /api/bookings`, `GET /api/customer/bookings`, `GET /api/customer/stats`, `PATCH /api/bookings/:id/cancel` |
| Vendor | `/api/vendor/stats`, `/services` (CRUD + availability), `/bookings` (accept / reject), `/transactions` |
| Admin | `/api/admin/stats`, `/users` (+ block), `/services` (+ status, delete), `/transactions` |
| Payments | `POST /api/payments/checkout`, `GET /api/payments/session/:id`, `POST /api/payments/cancel`, `POST /api/payments/webhook` |
