import { createApp } from "./app.js"
import { env } from "./core/config.js"
import { declareUndeclaredModels } from "./core/llm/verify.js"

const app = createApp()

app.listen(env.PORT, () => {
  console.log(`b-lang-engine running on http://localhost:${env.PORT} [${env.NODE_ENV}]`)

  // Ask the provider what the catalogue's never-declared models support, so their
  // capabilities default to the provider's claim instead of the column defaults.
  // Deliberately after listen and not awaited: the engine must start and serve even
  // with no network, and a model stays usable where its claim already fits.
  declareUndeclaredModels()
    .then(({ declared, missing }) => {
      if (declared.length > 0) console.log(`[llm] declared capabilities for ${declared.join(", ")}`)
      if (missing.length > 0) console.error(`[llm] not in OpenRouter's list: ${missing.join(", ")}`)
    })
    .catch((error: Error) => {
      console.error(`[llm] could not read OpenRouter's model list: ${error.message}`)
    })
})
