import { drizzle } from "drizzle-orm/neon-serverless"
import { env } from "../config.js"
import * as schema from "./schema.js"

export const db = drizzle(env.DATABASE_URL, { schema })
