import { describe, expect, it } from "vitest"
import { cookieDomainFor, parseOrigins, pickOrigin } from "./origins.js"

describe("parseOrigins", () => {
  it("splits a comma-separated list and trims each entry", () => {
    expect(parseOrigins("https://a.example , http://localhost:3000", "x")).toEqual([
      "https://a.example",
      "http://localhost:3000",
    ])
  })

  it("drops a trailing slash, so an origin compares equal however it was typed", () => {
    expect(parseOrigins("https://a.example/", "x")).toEqual(["https://a.example"])
  })

  it("falls back when unset or empty", () => {
    expect(parseOrigins(undefined, "http://localhost:3001")).toEqual(["http://localhost:3001"])
    expect(parseOrigins("  , ", "http://localhost:3001")).toEqual(["http://localhost:3001"])
  })
})

describe("pickOrigin", () => {
  const list = ["https://blv.bobbyugbebor.store", "http://localhost:3000"]

  it("takes the public origin in production", () => {
    expect(pickOrigin(list, "production")).toBe("https://blv.bobbyugbebor.store")
  })

  it("takes the localhost origin in development and in test", () => {
    expect(pickOrigin(list, "development")).toBe("http://localhost:3000")
    expect(pickOrigin(list, "test")).toBe("http://localhost:3000")
  })

  it("ignores the order the list was written in", () => {
    const reversed = [...list].reverse()
    expect(pickOrigin(reversed, "production")).toBe("https://blv.bobbyugbebor.store")
    expect(pickOrigin(reversed, "development")).toBe("http://localhost:3000")
  })

  it("falls back to the first entry when no origin is of the wanted kind", () => {
    expect(pickOrigin(["https://only.example"], "development")).toBe("https://only.example")
    expect(pickOrigin(["http://localhost:3000"], "production")).toBe("http://localhost:3000")
  })

  it("treats 127.0.0.1 as local", () => {
    expect(pickOrigin(["https://a.example", "http://127.0.0.1:3000"], "development")).toBe(
      "http://127.0.0.1:3000",
    )
  })
})

describe("cookieDomainFor", () => {
  it("is left off when the engine is on localhost", () => {
    // The bug this exists for: the browser discards the whole cookie, so a sign-in
    // succeeds and then immediately asks to sign in again.
    expect(cookieDomainFor("bobbyugbebor.store", "http://localhost:3001")).toBeNull()
    expect(cookieDomainFor("bobbyugbebor.store", "http://127.0.0.1:3001")).toBeNull()
  })

  it("is applied when the engine is that domain or a subdomain of it", () => {
    expect(cookieDomainFor("bobbyugbebor.store", "https://ble.bobbyugbebor.store")).toBe(
      "bobbyugbebor.store",
    )
    expect(cookieDomainFor("bobbyugbebor.store", "https://bobbyugbebor.store")).toBe(
      "bobbyugbebor.store",
    )
  })

  it("keeps a configured leading dot, but compares without it", () => {
    expect(cookieDomainFor(".bobbyugbebor.store", "https://ble.bobbyugbebor.store")).toBe(
      ".bobbyugbebor.store",
    )
  })

  it("is left off for an unrelated domain, and is not fooled by a suffix match", () => {
    expect(cookieDomainFor("bobbyugbebor.store", "https://engine.onrender.com")).toBeNull()
    // "notbobbyugbebor.store" ends with the string but is a different site.
    expect(cookieDomainFor("bobbyugbebor.store", "https://notbobbyugbebor.store")).toBeNull()
  })

  it("is left off when unset, blank, or the origin is unparseable", () => {
    expect(cookieDomainFor(undefined, "https://ble.bobbyugbebor.store")).toBeNull()
    expect(cookieDomainFor("  ", "https://ble.bobbyugbebor.store")).toBeNull()
    expect(cookieDomainFor("bobbyugbebor.store", "not-a-url")).toBeNull()
  })
})
