import { MongoClient } from "mongodb";

let client;
let db;
let connecting;

async function ensureIndexes(database) {
  await Promise.all([
    database.collection("services").createIndex({ status: 1, isActive: 1, createdAt: -1 }),
    database.collection("services").createIndex({ vendorId: 1, createdAt: -1 }),
    database.collection("bookings").createIndex({ vendorId: 1, createdAt: -1 }),
    database.collection("bookings").createIndex({ customerId: 1, createdAt: -1 }),
    // One active (pending/accepted) request per customer + service + event date. Race-safe.
    database.collection("bookings").createIndex({ activeKey: 1 }, { unique: true, sparse: true }),
    database.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
    database.collection("transactions").createIndex({ stripeInvoiceId: 1 }, { unique: true, sparse: true }),
    database.collection("transactions").createIndex({ vendorId: 1, createdAt: -1 }),
  ]);
}

export async function connectDB() {
  if (db) return db;
  if (!connecting) {
    connecting = (async () => {
      if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
      client = new MongoClient(process.env.MONGODB_URI);
      await client.connect();
      db = client.db(process.env.MONGODB_DB || "wedplan");
      await ensureIndexes(db);
      return db;
    })().catch((err) => {
      connecting = null;
      throw err;
    });
  }
  return connecting;
}

export const col = (name) => {
  if (!db) throw new Error("Database is not connected");
  return db.collection(name);
};
