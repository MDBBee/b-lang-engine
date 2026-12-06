/** Prints the origins config derives from the current environment. */
import { allowedOrigins, engineOrigin, frontendOrigin } from "../src/core/config.js"

console.log("NODE_ENV      :", process.env.NODE_ENV ?? "(unset -> development)")
console.log("frontendOrigin:", frontendOrigin)
console.log("engineOrigin  :", engineOrigin)
console.log("allowedOrigins:", allowedOrigins.join(" | "))
