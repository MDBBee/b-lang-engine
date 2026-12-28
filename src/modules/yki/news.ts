import { z } from "zod"
import { YKI_LEVELS, YKI_PARTS, type YkiLevel, type YkiPart } from "./blueprint.js"

const bilingual = z.object({ fi: z.string(), en: z.string() })

export const newsSchema = z.object({
  examFees: z.object({ basic: z.number(), intermediate: z.number(), advanced: z.number() }),
  partFees: z.object({
    listening: z.number(),
    speaking: z.number(),
    reading: z.number(),
    writing: z.number(),
  }),
  testDays: z.array(
    z.object({
      date: z.string(),
      registrationStart: z.string(),
      registrationEnd: z.string(),
      levels: z.array(z.enum(YKI_LEVELS)),
      parts: z.array(z.enum(YKI_PARTS)),
    }),
  ),
  cities: z.array(z.string()),
  notices: z.array(bilingual),
})

export type YkiNews = z.infer<typeof newsSchema>

export type Bilingual = z.infer<typeof bilingual>

const LEVEL_FI: Record<YkiLevel, string> = {
  basic: "Perustaso",
  intermediate: "Keskitaso",
  advanced: "Ylin taso",
}

const LEVEL_EN: Record<YkiLevel, string> = {
  basic: "Basic level",
  intermediate: "Intermediate level",
  advanced: "Advanced level",
}

const PART_FI: Record<YkiPart, string> = {
  listening: "Puheen ymmärtäminen",
  speaking: "Puhuminen",
  reading: "Tekstin ymmärtäminen",
  writing: "Kirjoittaminen",
}

const PART_EN: Record<YkiPart, string> = {
  listening: "Listening",
  speaking: "Speaking",
  reading: "Reading",
  writing: "Writing",
}

export function mainText(html: string): string {
  const main = html.match(/<main[\s\S]*<\/main>/)?.[0] ?? ""
  return main
    .replace(/<(script|style|svg|nav)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
}

export function finnishDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number)
  return `${day}.${month}.${year}`
}

function hasDate(source: string, iso: string): boolean {
  return new RegExp(`(?<!\\d)${finnishDate(iso).replaceAll(".", "\\.")}(?!\\d)`).test(source)
}

function hasFee(source: string, fee: number): boolean {
  return new RegExp(`(?<![\\d,])${String(fee).replace(".", ",")} euroa`).test(source)
}

export function ungrounded(news: YkiNews, source: string): string[] {
  const fees = [...Object.values(news.examFees), ...Object.values(news.partFees)]
  const missing = [
    ...fees.filter((fee) => !hasFee(source, fee)).map((fee) => `${fee} euros`),
    ...news.testDays
      .flatMap((day) => [day.date, day.registrationEnd])
      .filter((date) => !hasDate(source, date)),
    ...news.testDays
      .filter((day) => !(day.registrationStart <= day.registrationEnd))
      .map((day) => day.registrationStart),
    ...news.cities.filter((city) => !source.includes(city)),
  ]
  if (news.testDays.length === 0) missing.push("test days")
  if (news.cities.length === 0) missing.push("test centres")
  return missing
}

function sameDay(a: YkiNews["testDays"][number], b: YkiNews["testDays"][number]): boolean {
  const key = (day: YkiNews["testDays"][number]) =>
    [
      day.registrationStart,
      day.registrationEnd,
      [...day.levels].sort().join(),
      [...day.parts].sort().join(),
    ].join("|")
  return key(a) === key(b)
}

export function newsChanges(before: YkiNews | null, after: YkiNews, today: string): Bilingual[] {
  if (!before) return []
  const changes: Bilingual[] = []

  for (const level of YKI_LEVELS) {
    const [old, now] = [before.examFees[level], after.examFees[level]]
    if (old === now) continue
    changes.push({
      fi: `${LEVEL_FI[level]}: hinta ${old} € → ${now} €`,
      en: `${LEVEL_EN[level]}: fee €${old} → €${now}`,
    })
  }

  for (const part of YKI_PARTS) {
    const [old, now] = [before.partFees[part], after.partFees[part]]
    if (old === now) continue
    changes.push({
      fi: `${PART_FI[part]}: hinta ${old} € → ${now} €`,
      en: `${PART_EN[part]}: fee €${old} → €${now}`,
    })
  }

  for (const day of after.testDays) {
    const old = before.testDays.find((candidate) => candidate.date === day.date)
    const date = finnishDate(day.date)
    if (!old) changes.push({ fi: `Uusi testipäivä: ${date}`, en: `New test day: ${date}` })
    else if (!sameDay(old, day)) {
      changes.push({ fi: `Testipäivä muuttui: ${date}`, en: `Test day changed: ${date}` })
    }
  }

  for (const day of before.testDays) {
    if (day.date < today || after.testDays.some((candidate) => candidate.date === day.date)) {
      continue
    }
    const date = finnishDate(day.date)
    changes.push({ fi: `Testipäivä poistui: ${date}`, en: `Test day removed: ${date}` })
  }

  for (const city of after.cities.filter((name) => !before.cities.includes(name))) {
    changes.push({ fi: `Uusi testipaikkakunta: ${city}`, en: `New test city: ${city}` })
  }
  for (const city of before.cities.filter((name) => !after.cities.includes(name))) {
    changes.push({ fi: `Testipaikkakunta poistui: ${city}`, en: `Test city removed: ${city}` })
  }

  return changes
}

export function upcomingDays(news: YkiNews, today: string) {
  return news.testDays
    .filter((day) => day.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({
      ...day,
      registration:
        today < day.registrationStart
          ? ("upcoming" as const)
          : today <= day.registrationEnd
            ? ("open" as const)
            : ("closed" as const),
    }))
}

export function daysPerYear(news: YkiNews): { year: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const day of news.testDays) {
    const year = day.date.slice(0, 4)
    counts.set(year, (counts.get(year) ?? 0) + 1)
  }
  return [...counts].sort().map(([year, count]) => ({ year, count }))
}
