import type { BookingRequest } from "./booking.ts";
import type { AsyncBookingStore, BookingStatus } from "./booking-store.server.ts";
import {
  ANONYMIZE_PAYLOAD,
  BOOKINGS_PER_CLIENT_PER_HOUR,
  CLIENT_TABLE_SQL,
  clientLogCutoff,
  rateWindowStart,
  retentionCutoff,
} from "./data-policy.ts";
import { calculate } from "./pricing.ts";
import {
  dayRange,
  freeDays,
  earliestStart,
  freeTimes,
  offeredTimes,
  programInterval,
  seasonRange,
  type BusyInterval,
} from "./schedule.ts";

type Statement = {
  bind(...values: (string | number | null)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};
export type BookingDatabase = { prepare(sql: string): Statement };

type Row = {
  id: number;
  total: number;
  payload: string;
  hold_until: number;
  status: Exclude<BookingStatus, "expired">;
};
const active = "(status = 'confirmed' OR (status = 'pending' AND hold_until > ?))";
const currentStatus = (row: Row, now: number): BookingStatus =>
  row.status === "pending" && row.hold_until <= now ? "expired" : row.status;
const receipt = (row: Row) => ({ id: row.id, total: row.total, holdUntil: row.hold_until });
const booking = (row: Row) => JSON.parse(row.payload) as Omit<BookingRequest, "requestId">;

// The client table arrived after the first migration, so each isolate creates it once if needed.
const schemaReady = new WeakMap<BookingDatabase, Promise<void>>();
function ensureSchema(db: BookingDatabase) {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = (async () => {
      for (const sql of CLIENT_TABLE_SQL) await db.prepare(sql).bind().run();
    })();
    ready.catch(() => schemaReady.delete(db));
    schemaReady.set(db, ready);
  }
  return ready;
}

export function openD1BookingStore(db: BookingDatabase): AsyncBookingStore {
  async function busy(range: { start: number; end: number }, now: number) {
    const { results } = await db
      .prepare(
        `SELECT start_at, end_at FROM bookings WHERE start_at < ? AND end_at > ? AND ${active}`,
      )
      .bind(range.end, range.start, now)
      .all<BusyInterval>();
    return results;
  }

  return {
    async available(date, program, now = Date.now()) {
      return freeTimes(date, program, await busy(dayRange(date, program), now), now);
    },
    async calendar(program, now = Date.now()) {
      return freeDays(program, await busy(seasonRange(), now), now);
    },
    async book(request, now = Date.now(), client = null) {
      const { requestId, selection, name, contact, address, notes } = request;
      const { date, time, program } = selection;
      if (!date || !time || !program || !offeredTimes(date, program).includes(time)) {
        return { outcome: "invalid" };
      }
      const { start, end } = programInterval(date, time, program);
      const payload = JSON.stringify({ selection, name, contact, address, notes });
      const holdUntil = Math.min(start, now + 30 * 60_000);
      await ensureSchema(db);
      // The overlap check, the per-client limit and the insert are one SQL write.
      // The trigger adds the outbox row in that write.
      const created = await db
        .prepare(
          `
        INSERT INTO bookings (request_id, payload, start_at, end_at, total, hold_until)
        SELECT ?, ?, ?, ?, ?, ? WHERE ? >= ? AND NOT EXISTS (
          SELECT 1 FROM bookings WHERE start_at < ? AND end_at > ? AND ${active}
        ) AND (
          ? IS NULL OR (SELECT COUNT(*) FROM booking_clients WHERE client = ? AND created_at > ?) < ?
        )
        ON CONFLICT(request_id) DO NOTHING
        RETURNING id, total, hold_until
      `,
        )
        .bind(
          requestId,
          payload,
          start,
          end,
          calculate(selection).total,
          holdUntil,
          start,
          earliestStart(now),
          end,
          start,
          now,
          client,
          client,
          rateWindowStart(now),
          BOOKINGS_PER_CLIENT_PER_HOUR,
        )
        .first<Row>();
      if (created) {
        if (client) {
          await db
            .prepare(
              "INSERT INTO booking_clients (booking_id, client, created_at) VALUES (?, ?, ?)",
            )
            .bind(created.id, client, now)
            .run();
        }
        return { outcome: "created", receipt: receipt(created) };
      }
      const previous = await db
        .prepare("SELECT * FROM bookings WHERE request_id = ?")
        .bind(requestId)
        .first<Row>();
      if (!previous) {
        if (client) {
          const recent = await db
            .prepare(
              "SELECT COUNT(*) AS count FROM booking_clients WHERE client = ? AND created_at > ?",
            )
            .bind(client, rateWindowStart(now))
            .first<{ count: number }>();
          if ((recent?.count ?? 0) >= BOOKINGS_PER_CLIENT_PER_HOUR) return { outcome: "limited" };
        }
        return { outcome: "unavailable" };
      }
      if (previous.payload !== payload) return { outcome: "duplicate" };
      const status = currentStatus(previous, now);
      if (status === "expired" || status === "rejected") return { outcome: status };
      return { outcome: "existing", receipt: receipt(previous) };
    },
    async decide(id, decision, now = Date.now()) {
      const row = await db
        .prepare(
          `
        UPDATE bookings SET status = CASE
          WHEN status = 'pending' AND hold_until > ? THEN ? ELSE status END
        WHERE id = ? RETURNING *
      `,
        )
        .bind(now, decision, id)
        .first<Row>();
      return (
        row && {
          status: row.status === "pending" ? "expired" : row.status,
          booking: booking(row),
          total: row.total,
          holdUntil: row.hold_until,
        }
      );
    },
    async nextNotification(now = Date.now()) {
      const lease = crypto.randomUUID();
      const next = await db
        .prepare(
          `
        UPDATE telegram_outbox SET lease = ?, lease_until = ?
        WHERE booking_id = (
          SELECT booking_id FROM telegram_outbox WHERE sent_at IS NULL AND next_attempt <= ?
            AND (lease_until IS NULL OR lease_until <= ?)
          ORDER BY next_attempt, booking_id LIMIT 1
        )
        RETURNING booking_id, attempts
      `,
        )
        .bind(lease, now + 60_000, now, now)
        .first<{ booking_id: number; attempts: number }>();
      if (!next) return null;
      const row = await db
        .prepare("SELECT * FROM bookings WHERE id = ?")
        .bind(next.booking_id)
        .first<Row>();
      if (!row) return null;
      return {
        id: row.id,
        attempts: next.attempts,
        lease,
        status: currentStatus(row, now),
        booking: booking(row),
        total: row.total,
        holdUntil: row.hold_until,
      };
    },
    async delivered(id, lease, now = Date.now()) {
      await db
        .prepare(
          `
        UPDATE telegram_outbox SET sent_at = ?, lease = NULL, lease_until = NULL
        WHERE booking_id = ? AND lease = ?
      `,
        )
        .bind(now, id, lease)
        .run();
    },
    async reschedule(id, lease, nextAttempt) {
      await db
        .prepare(
          `
        UPDATE telegram_outbox SET next_attempt = ?, attempts = attempts + 1,
          lease = NULL, lease_until = NULL WHERE booking_id = ? AND lease = ?
      `,
        )
        .bind(nextAttempt, id, lease)
        .run();
    },
    async purge(now = Date.now()) {
      await ensureSchema(db);
      const anonymized = await db
        .prepare(
          `UPDATE bookings SET payload = ${ANONYMIZE_PAYLOAD}
           WHERE end_at < ? AND json_extract(payload, '$.contact') <> '' RETURNING id`,
        )
        .bind(retentionCutoff(now))
        .all<{ id: number }>();
      const clients = await db
        .prepare("DELETE FROM booking_clients WHERE created_at < ? RETURNING booking_id")
        .bind(clientLogCutoff(now))
        .all<{ booking_id: number }>();
      return { anonymized: anonymized.results.length, clients: clients.results.length };
    },
  };
}
