const TAG_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

export function nameTag(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return Array.from(bytes, (byte) => TAG_ALPHABET[byte % TAG_ALPHABET.length]).join("")
}
