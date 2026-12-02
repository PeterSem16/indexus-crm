import type { Express, RequestHandler } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { systemMs365Connections, userMs365Connections, userMs365SharedMailboxes, users } from "../../shared/schema";

/**
 * Mailboxes that can be chosen for the internal lookup ZIP: connected personal mailboxes, their active shared
 * mailboxes and connected system mailboxes. Listing is admin-only and never grants access; the action re-checks
 * ownership and the live connection at run time.
 */
export function registerInternalLookupRoutes(app: Express, requireAdmin: RequestHandler) {
  app.get("/api/automation/internal-lookup/mailboxes", requireAdmin, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const personal = await db.select({ userId: users.id, name: users.fullName, email: userMs365Connections.email })
        .from(userMs365Connections).innerJoin(users, eq(users.id, userMs365Connections.userId))
        .where(and(eq(userMs365Connections.isConnected, true), eq(users.isActive, true)));
      const owners = new Map(personal.map(owner => [owner.userId, owner]));
      const shared = await db.select({ userId: userMs365SharedMailboxes.userId, email: userMs365SharedMailboxes.email,
        name: userMs365SharedMailboxes.displayName }).from(userMs365SharedMailboxes).where(eq(userMs365SharedMailboxes.isActive, true));
      const system = await db.select({ country: systemMs365Connections.countryCode, email: systemMs365Connections.email })
        .from(systemMs365Connections).where(eq(systemMs365Connections.isConnected, true));
      const clean = (value: string | null | undefined) => (value || "").trim().toLowerCase();
      res.json([
        ...shared.filter(item => owners.has(item.userId) && clean(item.email)).map(item => ({ kind: "shared", userId: item.userId,
          email: clean(item.email), name: item.name || clean(item.email), owner: owners.get(item.userId)!.name || "" })),
        ...system.filter(item => /^[A-Z]{2}$/.test(item.country) && clean(item.email)).map(item => ({ kind: "system",
          userId: `system:${item.country}`, email: clean(item.email), name: clean(item.email), owner: item.country })),
        ...personal.filter(item => clean(item.email)).map(item => ({ kind: "personal", userId: item.userId,
          email: clean(item.email), name: clean(item.email), owner: item.name || "" })),
      ]);
    } catch {
      res.status(500).json({ error: "Mailboxes unavailable" });
    }
  });
}
