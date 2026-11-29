/**
 * How long personal data is kept and how often one client may book. The privacy policy quotes
 * these values, so change them here and the page follows.
 */

/** Name, contact, address and notes are erased this many days after the visit. */
export const PERSONAL_DATA_RETENTION_DAYS = 183;
/** A hashed IP address is kept this long to limit repeated booking requests. */
export const CLIENT_LOG_HOURS = 24;
/** New booking requests one IP address may create per hour. */
export const BOOKINGS_PER_CLIENT_PER_HOUR = 3;

const HOUR = 60 * 60_000;

export function retentionCutoff(now: number) {
  return now - PERSONAL_DATA_RETENTION_DAYS * 24 * HOUR;
}

export function clientLogCutoff(now: number) {
  return now - CLIENT_LOG_HOURS * HOUR;
}

export function rateWindowStart(now: number) {
  return now - HOUR;
}

/** One-way key for an IP address, so the address itself is never stored. */
export async function clientKey(ip: string | null | undefined): Promise<string | null> {
  const value = ip?.trim();
  if (!value) return null;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`phuket-santa-client:${value}`),
  );
  return [...new Uint8Array(digest)]
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** SQL that erases the personal fields of a stored booking and keeps the order details. */
export const ANONYMIZE_PAYLOAD = `json_set(payload, '$.name', '', '$.contact', '', '$.address', '', '$.notes', '')`;

export const CLIENT_TABLE_SQL = [
  `CREATE TABLE IF NOT EXISTS booking_clients (
    booking_id INTEGER PRIMARY KEY REFERENCES bookings(id),
    client TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS booking_clients_recent ON booking_clients(client, created_at)",
];
