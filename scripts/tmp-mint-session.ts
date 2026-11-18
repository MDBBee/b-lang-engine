import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../src/core/database/index.js";
import { session, user } from "../src/core/database/schema.js";

const [admin] = await db.select().from(user).where(eq(user.role, "admin")).limit(1);
if (!admin) {
  console.log("no admin user");
  process.exit(0);
}

const token = randomUUID();
await db.insert(session).values({
  id: randomUUID(),
  token,
  userId: admin.id,
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  ipAddress: "127.0.0.1",
  userAgent: "verify-script",
});
console.log("TOKEN=" + token);
console.log("USER=" + admin.id);
process.exit(0);
