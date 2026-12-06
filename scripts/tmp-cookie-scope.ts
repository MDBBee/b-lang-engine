/** Prints the session cookie's name and attributes for the current environment. */
import { getCookies } from "better-auth/cookies"
import { auth } from "../src/core/auth/auth.js"

const cookies = getCookies((auth as unknown as { options: Parameters<typeof getCookies>[0] }).options)
console.log("COOKIE_DOMAIN:", process.env.COOKIE_DOMAIN ?? "(unset)", "|", JSON.stringify(cookies.sessionToken))
