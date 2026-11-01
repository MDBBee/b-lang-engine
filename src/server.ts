import { createApp } from "./app.js"
import { env } from "./core/config.js"

const app = createApp()

app.listen(env.PORT, () => {
  console.log(`b-lang-engine running on http://localhost:${env.PORT} [${env.NODE_ENV}]`)
})
