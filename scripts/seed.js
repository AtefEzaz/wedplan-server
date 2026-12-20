/**
 * Seeds an admin account plus demo vendor, customer and services.
 *
 * Accounts are created through the live Better Auth endpoint (so passwords are hashed
 * exactly the way Better Auth expects), then roles are assigned directly in MongoDB.
 * Admin access can never be obtained through public registration.
 *
 *   npm run seed
 */
import "dotenv/config";
import { MongoClient } from "mongodb";

const AUTH_URL = (process.env.AUTH_URL || "http://localhost:3000").replace(/\/$/, "");
const accounts = [
  { name: process.env.ADMIN_NAME || "WedPlan Admin", email: process.env.ADMIN_EMAIL || "admin@wedplan.com", password: process.env.ADMIN_PASSWORD || "Admin123", role: "admin" },
  { name: "Maya Rahman", email: "vendor@wedplan.com", password: "Vendor123", role: "vendor", businessName: "Maya & Co. Weddings" },
  { name: "Arif Hasan", email: "customer@wedplan.com", password: "Customer123", role: "customer" },
];

const img = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1200&q=80`;
const services = [
  ["Golden Hour Wedding Photography", "Photography & Videography", "Full-day candid and editorial coverage by two photographers, with a private online gallery, 400+ edited photographs and a printed heirloom album.", 1800, "Dhaka", "photo-1519741497674-611481863552"],
  ["Cinematic Wedding Films", "Photography & Videography", "A cinematic highlight film, full ceremony edit and drone footage. Delivered in 4K within six weeks of your wedding day.", 2400, "Chattogram", "photo-1522673607200-164d1b6ce486"],
  ["The Glasshouse Garden Venue", "Wedding Venues", "A light-filled glasshouse and lawn for up to 300 guests, with a bridal suite, on-site parking and a dedicated day-of coordinator.", 5200, "Gazipur", "photo-1519225421980-715cb0215aed"],
  ["Lakeside Resort Weddings", "Wedding Venues", "Ceremony and reception beside the lake with 40 guest rooms for your family. Packages include décor lighting and a sunset photo session.", 7400, "Sylhet", "photo-1537633552985-df8429e8048b"],
  ["Petal & Thread Floral Design", "Decoration & Florist", "Bespoke stage design, aisle arrangements, bridal bouquets and centrepieces using seasonal flowers sourced from local growers.", 1500, "Dhaka", "photo-1478146896981-b80fe463b330"],
  ["Royal Feast Catering", "Catering Services", "Multi-course Bengali and continental menus, live stations and a tasting session for the couple. Service staff and equipment included.", 3200, "Dhaka", "photo-1511795409834-ef04bbd61622"],
  ["Bridal Glow Studio", "Makeup & Styling", "Bridal makeup, hair styling and draping for the bride plus two family members, with a trial session before the wedding.", 650, "Cox's Bazar", "photo-1465495976277-4387d4b0b4c6"],
  ["Heirloom Bridal Couture", "Wedding Fashion", "Made-to-measure bridal wear and groom sherwanis with hand embroidery. Three fittings are included in every commission.", 2900, "Dhaka", "photo-1469371670807-013ccf25f16a"],
];

async function signUp(a) {
  const res = await fetch(`${AUTH_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: AUTH_URL },
    body: JSON.stringify({ name: a.name, email: a.email, password: a.password }),
  });
  if (res.ok) return console.log(`  created ${a.email}`);
  const body = await res.text();
  if (/exist/i.test(body) || res.status === 422) return console.log(`  ${a.email} already exists`);
  throw new Error(`Sign up failed for ${a.email} (${res.status}): ${body}`);
}

const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || "wedplan");

  console.log(`Creating accounts through ${AUTH_URL} ...`);
  for (const a of accounts) await signUp(a);

  for (const a of accounts) {
    const set = { role: a.role, isBlocked: false, emailVerified: true };
    if (a.businessName) set.businessName = a.businessName;
    const { matchedCount } = await db.collection("user").updateOne({ email: a.email }, { $set: set });
    if (!matchedCount) throw new Error(`User ${a.email} was not found after sign up`);
  }

  const vendor = await db.collection("user").findOne({ email: "vendor@wedplan.com" });
  if ((await db.collection("services").countDocuments({ seed: true })) === 0) {
    const now = Date.now();
    await db.collection("services").insertMany(
      services.map(([serviceName, category, description, price, location, photo], i) => ({
        vendorId: vendor._id, serviceName, category, description, price, location,
        images: [img(photo)], status: "approved", isActive: true, seed: true,
        createdAt: new Date(now - i * 3_600_000), updatedAt: new Date(),
      }))
    );
    console.log(`Inserted ${services.length} demo services`);
  } else {
    console.log("Demo services already present");
  }

  console.log("\nSeed complete.\n  Admin    :", accounts[0].email, "/", accounts[0].password, "\n  Vendor   : vendor@wedplan.com / Vendor123\n  Customer : customer@wedplan.com / Customer123");
} finally {
  await client.close();
}
