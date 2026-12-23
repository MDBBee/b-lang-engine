/**
 * Which row answers "how is my speech converted", per account. **Read-only.**
 *
 * The gear is personal to an admin and app-wide for everyone else, and those two are
 * resolved by one function. Nothing typechecks that, and a wrong answer here is silent —
 * the menu would tick one model while another transcribes.
 *
 *   pnpm tsx scripts/tmp-stt-choice-resolve.ts
 */
import { db } from "../src/core/database/index.js"
import { user, appSettings } from "../src/core/database/schema.js"
import { getSttChoice, getUserSettings } from "../src/modules/settings/service.js"

async function main() {
  const rows = await db
    .select({ id: appSettings.userId, model: appSettings.sttModel })
    .from(appSettings)
  console.log("app_settings rows holding an stt model:")
  for (const row of rows) console.log(`  ${row.id} -> ${JSON.stringify(row.model)}`)

  const people = await db.select({ id: user.id, email: user.email, role: user.role }).from(user)
  console.log(`\n${people.length} accounts:`)
  for (const person of people) {
    const choice = await getSttChoice(person.id)
    const viaSettings = await getUserSettings(person.id)
    const own = rows.find((row) => row.id === person.id)
    console.log(
      `  ${person.role.padEnd(5)} ${person.email.padEnd(32)} ` +
        `stt=${String(choice.sttModel).padEnd(12)} ` +
        `(own row: ${own ? JSON.stringify(own.model) : "none"}, ` +
        `getUserSettings: ${JSON.stringify(viaSettings.sttModel)})`,
    )
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
