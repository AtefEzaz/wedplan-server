import { Router } from "express";
import { col } from "../db.js";
import {
  CATEGORIES, FREE_LIMIT, PREMIUM_PRICE, PUBLIC_FILTER, HttpError, asyncHandler, escapeRegex,
  idOr400, paginate, shapeService, vendorStages,
} from "../utils.js";

const router = Router();

const SORTS = {
  newest: { createdAt: -1 },
  price_asc: { price: 1, _id: 1 },
  price_desc: { price: -1, _id: 1 },
};

router.get("/plans", (req, res) => res.json({ freeLimit: FREE_LIMIT, premiumPrice: PREMIUM_PRICE, currency: "usd" }));

router.get(
  "/categories",
  asyncHandler(async (req, res) => {
    const rows = await col("services").aggregate([{ $match: PUBLIC_FILTER }, { $group: { _id: "$category", count: { $sum: 1 } } }]).toArray();
    const counts = Object.fromEntries(rows.map((r) => [r._id, r.count]));
    res.json(CATEGORIES.map((name) => ({ name, count: counts[name] || 0 })));
  })
);

router.get(
  "/locations",
  asyncHandler(async (req, res) => {
    const locations = await col("services").distinct("location", PUBLIC_FILTER);
    res.json(locations.sort((a, b) => a.localeCompare(b)));
  })
);

// Public listing — approved + active services only
router.get(
  "/services",
  asyncHandler(async (req, res) => {
    const { search, category, location, minPrice, maxPrice, sort = "newest" } = req.query;
    const { page, limit, skip } = paginate(req.query, 9, 24);
    const filter = { ...PUBLIC_FILTER };

    if (typeof search === "string" && search.trim()) {
      const rx = new RegExp(escapeRegex(search.trim().slice(0, 60)), "i");
      filter.$or = [{ serviceName: rx }, { description: rx }];
    }
    if (typeof category === "string" && CATEGORIES.includes(category)) filter.category = category;
    if (typeof location === "string" && location.trim()) filter.location = new RegExp(`^${escapeRegex(location.trim())}$`, "i");

    const price = {};
    if (Number(minPrice) > 0) price.$gte = Number(minPrice);
    if (Number(maxPrice) > 0) price.$lte = Number(maxPrice);
    if (Object.keys(price).length) filter.price = price;

    const [items, total] = await Promise.all([
      col("services")
        .aggregate([{ $match: filter }, { $sort: SORTS[sort] || SORTS.newest }, { $skip: skip }, { $limit: limit }, ...vendorStages])
        .toArray(),
      col("services").countDocuments(filter),
    ]);
    res.json({ items: items.map(shapeService), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  })
);

router.get(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const _id = idOr400(req.params.id, "service id");
    const [service] = await col("services")
      .aggregate([{ $match: { _id, ...PUBLIC_FILTER } }, ...vendorStages])
      .toArray();
    if (!service) throw new HttpError(404, "This service does not exist or is no longer available");
    res.json(shapeService(service));
  })
);

export default router;
