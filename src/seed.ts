import fs from "node:fs/promises"
import path from "node:path"
import { and, eq } from "drizzle-orm"
import { db } from "./core/database/index.js"
import { user, lectures, lectureFiles, lectureChunks, tutorials } from "./core/database/schema.js"
import { uploadBuffer, buildKey, objectExists } from "./core/storage/s3.js"

const SEED_USER_EMAIL = process.env.SEED_USER_EMAIL?.trim()
const SEED_LECTURE_NAME = "Chapter 2 — Where are you from?"
const DATA_DIR = path.resolve("data-png")
const FILES = [
  {
    filename: "ch2-1.png",
    extractedText: `Kappale 2: Minkämaalainen sinä olet?\n\nKurssi loppuu kello 20. Muut opiskelijat menevät kotiin, mutta Alex, Olga ja Pedro menevät kioskille. Alex ja Pedro ostavat jäätelöä. Jäätelö maksaa 3 euroa. Olga ei osta jäätelöä, koska hän säästää rahaa. Sitten he istuvat puistossa ja puhuvat ja nauravat.\n\nOlga: Pedro, minkämaalainen sinä olet?\nPedro: Minä olen brasilialainen. Entä sinä?\nOlga: Minä olen venäläinen. Entä Alex, mistä sinä olet kotoisin?\nAlex: Minä olen kotoisin Johannesburgista, Etelä-Afrikasta.\nOlga: Ai jaa, mitä kieltä sinä puhut?\nAlex: Minun äidinkieleni on englanti, mutta puhun myös vähän espanjaa.\nOlga: Pedro, onko sinun äidinkielesi espanja?\nPedro: Ei, minä en puhu espanjaa. Brasiliassa me puhumme portugalia.\nAlex: Ai niin, totta!\n\nOlga asuu Puistolassa Pohjois-Helsingissä ja menee kotiin bussilla 75. Pedro asuu Espoossa ja menee ensin bussilla ja sitten metrolla.`,
  },
  {
    filename: "ch2-2.png",
    extractedText: `Kappale 2: Sanasto\n\nminkämaalainen — of what nationality; loppua — to end; muu — other; opiskelija — student; mennä — to go; koti — home; mutta — but; kioski — kiosk; ostaa — to buy; jäätelö — ice cream; maksaa — to cost; euro — euro; ei — no/not; koska — because; säästää — to save; raha — money; sitten — then; istua — to sit; puisto — park; puhua — to speak; nauraa — to laugh.\n\nbrasilialainen — Brazilian; venäläinen — Russian; mistä — from where; kotoisin — originally from; Etelä-Afrikka — South Africa; kieli — language; äidinkieli — native language; englanti — English; myös — also; vähän — a little; espanja — Spanish; portugali — Portuguese; ajaa — to drive; bussipysäkki — bus stop; asua — to live; bussi — bus; ensin — first; metro — metro; nyt — now; tulla — to come.\n\nPikkusanat: muu, mutta, ja, koska, sitten, myös, ei ... vaan, nyt, ensin, vähän.`,
  },
  {
    filename: "ch2-3.png",
    extractedText: `Kappale 2: Maat, kansalaisuudet ja kielet\n\nSuomi — suomalainen — suomi\nRanska — ranskalainen — ranska\nKreikka — kreikkalainen — kreikka\nIslanti — islantilainen — islanti\nEgypti — egyptiläinen — arabia\nVenäjä — venäläinen — venäjä\nPakistan — pakistanilainen — urdu\n\nMistä sinä olet kotoisin? Olen kotoisin Suomesta.\nMinkämaalainen sinä olet? Olen suomalainen.\nMitä kieltä sinä puhut? Puhun suomea.\n\nOlen kotoisin Ranskasta. Olen ranskalainen. Puhun ranskaa. Olen kotoisin Venäjältä. Olen venäläinen. Puhun venäjää.`,
  },
  {
    filename: "ch2-4.png",
    extractedText: `Kappale 2: Jäätelökioskilla\n\nMyyjä: Hei.\nPedro: Hei. Mitä jäätelö maksaa?\nMyyjä: Yksi pallo maksaa 3 euroa ja kaksi palloa 5 euroa.\nPedro: Okei. No minä otan sitten kaksi palloa suklaata.\nMyyjä: Okei. Entä sulle?\nAlex: Minä otan kaksi palloa: vaniljaa ja mansikkaa.\nMyyjä: Selvä. Tuleeks muuta?\nPedro: Ei kiitos.\nMyyjä: Tässä. 10 euroa yhteensä. Tuleeks nää samasta?\nAlex: Joo tulee. Mä maksan nää. Kortilla, kiitos.\nMyyjä: Kiitos. Tarviitko kuittia?\nAlex: Ei kiitti.\nMyyjä: Selvä.\nAlex: Kiitti, moi!\nMyyjä: Kiitos, moi moi!\n\nPuhekieltä: mä = minä; sä = sinä; sulle = sinulle; nää = nämä; tuleeks = tuleeko; tarviitko = tarvitsetko; kiitti = kiitos.`,
  },
]

const CHUNK_TEXTS = [
  "Kappale 2: Minkämaalainen sinä olet? Mistä sinä olet kotoisin? Olga kysyy Pedrolta: ‘Minkämaalainen sinä olet?’ Pedro vastaa: ‘Minä olen brasilialainen.’ Alex on kotoisin Johannesburgista, Etelä-Afrikasta. Hänen äidinkielensä on englanti, ja hän puhuu myös vähän espanjaa. Brasiliassa puhutaan portugalia. Alex asuu Espoossa ja menee kotiin ensin bussilla ja sitten metrolla.",
  "Sanasto: minkämaalainen = of what nationality; kotoisin = originally from; äidinkieli = native language; puhua = to speak; vähän = a little; myös = also; säästää rahaa = to save money; bussipysäkki = bus stop; ensin = first; sitten = then. Examples: ‘Mitä kieltä sinä puhut?’ — ‘Puhun suomea.’ ‘Minä en asu Helsingissä vaan Espoossa.’",
  "Maat, kansalaisuudet ja kielet: Suomi — suomalainen — suomi; Ranska — ranskalainen — ranska; Kreikka — kreikkalainen — kreikka; Islanti — islantilainen — islanti; Egypti — egyptiläinen — arabia; Venäjä — venäläinen — venäjä; Pakistan — pakistanilainen — urdu. Ask ‘Mistä sinä olet kotoisin?’ and answer ‘Olen kotoisin Suomesta.’ Ask ‘Minkämaalainen sinä olet?’ and answer ‘Olen suomalainen.’",
  "Jäätelökioskilla: ‘Mitä jäätelö maksaa?’ — ‘Yksi pallo maksaa 3 euroa ja kaksi palloa 5 euroa.’ ‘Minä otan sitten kaksi palloa suklaata.’ ‘Tuleeko muuta?’ — ‘Ei kiitos.’ ‘Kymmenen euroa yhteensä. Tuleeko nämä samasta?’ — ‘Joo tulee. Minä maksan nämä. Kortilla, kiitos.’ Puhekieltä: mä = minä, sä = sinä, nää = nämä, tuleeks = tuleeko, kiitti = kiitos.",
]

const TUTORIAL_CONTENT = [
  "# Chapter 2: Where Are You From?",
  "",
  "## What you will learn",
  "Ask where someone is from, describe nationality and languages, talk about getting home, and order ice cream at a kiosk.",
  "",
  "## Ask about someone's background",
  "- **Mistä sinä olet kotoisin?** — Where are you from?",
  "- **Olen kotoisin Suomesta.** — I am from Finland.",
  "- **Minkämaalainen sinä olet?** — What nationality are you?",
  "- **Olen suomalainen.** — I am Finnish.",
  "- **Mitä kieltä sinä puhut?** — What language do you speak?",
  "- **Puhun suomea ja vähän espanjaa.** — I speak Finnish and a little Spanish.",
  "",
  "## Countries, nationalities, and languages",
  "- **Suomi → suomalainen → suomi** — Finland → Finnish person → Finnish language",
  "- **Ranska → ranskalainen → ranska** — France → French person → French language",
  "- **Venäjä → venäläinen → venäjä** — Russia → Russian person → Russian language",
  "- **Brasilia → brasilialainen → portugali** — Brazil → Brazilian person → Portuguese language",
  "- **ei ... vaan** means **not ... but/rather**: *En asu Helsingissä vaan Espoossa.*",
  "",
  "## Getting around",
  "- **Missä sinä asut?** — Where do you live?",
  "- **Asun Espoossa.** — I live in Espoo.",
  "- **Menen ensin bussilla ja sitten metrolla.** — First I go by bus, then by metro.",
  "",
  "## At the ice-cream kiosk",
  "- **Mitä jäätelö maksaa?** — How much is the ice cream?",
  "- **Yksi pallo maksaa kolme euroa.** — One scoop costs three euros.",
  "- **Minä otan kaksi palloa suklaata.** — I will have two scoops of chocolate.",
  "- **Tuleeko muuta? — Ei kiitos.** — Anything else? — No, thank you.",
  "- **Kortilla, kiitos.** — By card, please.",
  "",
  "## A note on spoken Finnish",
  "In casual speech, *minä* often becomes *mä*, *sinä* becomes *sä*, and *kiitos* becomes *kiitti*. You will hear these forms in the kiosk dialogue.",
].join("\n")

async function seed() {
  if (!SEED_USER_EMAIL) {
    throw new Error("Set SEED_USER_EMAIL to an existing verified b-lang account before seeding.")
  }

  const [seedUser] = await db.select().from(user).where(eq(user.email, SEED_USER_EMAIL)).limit(1)
  if (!seedUser) {
    throw new Error("No Better Auth account matches SEED_USER_EMAIL in the configured database.")
  }
  if (!seedUser.emailVerified) {
    throw new Error(
      "The Better Auth account set by SEED_USER_EMAIL must verify its email before seeding.",
    )
  }

  const [existingLecture] = await db
    .select()
    .from(lectures)
    .where(and(eq(lectures.userId, seedUser.id), eq(lectures.name, SEED_LECTURE_NAME)))
    .limit(1)
  const [lecture] = existingLecture
    ? [existingLecture]
    : await db
        .insert(lectures)
        .values({
          userId: seedUser.id,
          name: SEED_LECTURE_NAME,
        })
        .returning()
  console.log(
    `${existingLecture ? "Refreshing" : "Created"} lecture: ${lecture.name} (${lecture.id})`,
  )

  for (const [index, file] of FILES.entries()) {
    const buffer = await fs.readFile(path.join(DATA_DIR, file.filename))
    const storageKey = buildKey(seedUser.id, lecture.id, file.filename)
    await uploadBuffer(storageKey, buffer, "image/png")
    const uploadedFile = await objectExists(storageKey)
    if (!uploadedFile.exists || uploadedFile.size !== buffer.length) {
      throw new Error(`Seed upload verification failed for ${file.filename}`)
    }
    console.log(`Uploaded ${file.filename} -> ${storageKey}`)

    const title = `Chapter 2 — Page ${29 + index}`
    const [existingFile] = await db
      .select()
      .from(lectureFiles)
      .where(and(eq(lectureFiles.lectureId, lecture.id), eq(lectureFiles.title, title)))
      .limit(1)

    if (existingFile) {
      await db
        .update(lectureFiles)
        .set({
          storageKey,
          status: "completed",
          extractionStatus: "completed",
          fileUrls: [storageKey],
          pageCount: 1,
          extractedText: file.extractedText,
        })
        .where(eq(lectureFiles.id, existingFile.id))
    } else {
      await db.insert(lectureFiles).values({
        lectureId: lecture.id,
        title,
        storageKey,
        status: "completed",
        extractionStatus: "completed",
        fileUrls: [storageKey],
        pageCount: 1,
        extractedText: file.extractedText,
      })
    }
  }

  if (existingLecture) {
    console.log(
      `Refreshed ${FILES.length} lecture files; existing chunks and tutorial were preserved`,
    )
    return
  }

  for (let i = 0; i < CHUNK_TEXTS.length; i++) {
    await db.insert(lectureChunks).values({
      lectureId: lecture.id,
      chunkIndex: i,
      text: CHUNK_TEXTS[i],
      tokenCount: CHUNK_TEXTS[i].split(/\s+/).length,
    })
  }
  console.log(`Inserted ${CHUNK_TEXTS.length} lecture chunks`)

  await db.insert(tutorials).values({
    lectureId: lecture.id,
    content: TUTORIAL_CONTENT,
    generatedAt: new Date(),
  })
  console.log("Inserted tutorial")

  console.log("\nSeed complete!")
}

seed().catch((err) => {
  console.error("Seed failed:", err)
  process.exit(1)
})
