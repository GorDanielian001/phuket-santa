import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { createBookingApi } from "../src/lib/booking-api.server.ts";
import { openBookingStore } from "../src/lib/booking-store.server.ts";
import { programPrice } from "../src/lib/pricing.ts";
import { normalizeSlot, offeredTimes, phuketTimestamp } from "../src/lib/schedule.ts";
import { createTelegram } from "../src/lib/telegram.server.ts";

const now = phuketTimestamp("2026-12-30", "10:00");
const date = "2026-12-30";
const eve = "2026-12-31";
const newYear = "2027-01-01";
const telegramConfig = {
  token: "123:fake",
  chatId: "123456789",
  secret: "testing-secret-only",
};

function request(time = "16:00", program = "khorovod", day = date) {
  return {
    requestId: randomUUID(),
    name: "Анна",
    contact: "@anna_example",
    address: "Вилла в Камале",
    notes: "",
    selection: {
      date: day,
      time,
      program,
      kids: 2,
      venue: "villa",
      district: "kamala",
      extras: { gifts: false, photographer: false, letter: false },
    },
  };
}

function setup(t) {
  const store = openBookingStore(":memory:");
  t.after(() => store.close());
  return store;
}

function post(path, body, headers = {}) {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function callback(id, action, chatId = telegramConfig.chatId, fromId = chatId) {
  return {
    callback_query: {
      id: "sample-callback",
      data: `${action}:${id}`,
      from: { id: Number(fromId) },
      message: { message_id: 5, chat: { id: Number(chatId), type: "private" } },
    },
  };
}

test("all price bands, schedule boundaries and midnight booking options", () => {
  const programs = ["express", "khorovod", "vip"];
  const at = (day, time) => programs.map((program) => programPrice(program, day, time));
  assert.deepEqual(at(date, "22:00"), [8000, 10500, 16000]);
  assert.deepEqual(at(eve, "16:30"), [10000, 13000, 19000]);
  assert.deepEqual(at(eve, "17:00"), [13000, 17000, 24000]);
  assert.deepEqual(at(eve, "20:30"), [13000, 17000, 24000]);
  assert.deepEqual(at(eve, "21:00"), [16000, 20000, 29000]);
  assert.deepEqual(at(eve, "23:00"), [16000, 20000, 29000]);
  assert.deepEqual(at(eve, "24:00"), [32000, 40000, null]);
  assert.deepEqual(at(newYear, "10:00"), [8000, 10500, 16000]);
  assert.deepEqual(offeredTimes(date, "express").slice(0, 3), ["10:00", "10:30", "11:00"]);
  assert.equal(offeredTimes(date, "express").at(-1), "22:00");
  assert.deepEqual(offeredTimes(eve, "express").slice(-2), ["23:00", "24:00"]);
  assert.equal(offeredTimes(eve, "vip").at(-1), "23:00");
  assert.equal(offeredTimes(newYear, "express")[0], "10:00");
  assert.equal(phuketTimestamp(eve, "24:00"), Date.parse("2026-12-31T17:00:00Z"));
  assert.equal(phuketTimestamp(eve, "00:00"), Date.parse("2026-12-30T17:00:00Z"));
  assert.deepEqual(normalizeSlot(newYear, "00:00"), { date: eve, time: "24:00" });
  assert.deepEqual(normalizeSlot(newYear, "10:00"), { date: newYear, time: "10:00" });
});

test("the actual duration blocks overlapping starts in both directions", (t) => {
  const store = setup(t);
  assert.equal(store.book(request("16:00", "express"), now).outcome, "created");
  assert.equal(store.book(request("16:00", "khorovod"), now).outcome, "unavailable");
  assert.equal(store.book(request("15:30", "vip"), now).outcome, "unavailable");
  assert.equal(store.book(request("15:30", "khorovod"), now).outcome, "created");
  assert.equal(store.book(request("16:30", "vip"), now).outcome, "created");
  const free = store.available(date, "express", now);
  assert(!free.includes("17:00"));
  assert(free.includes("17:30"));
});

test("starts closer than two hours from now are not offered", (t) => {
  const store = setup(t);
  const free = store.available(date, "express", now);
  assert.equal(free[0], "12:00");
  assert.equal(store.book(request("11:30", "express"), now).outcome, "unavailable");
  assert.equal(store.calendar("express", now)[date], free.length);
  assert.equal(store.calendar("express", now)["2026-12-29"], 0);
  assert.equal(store.calendar("express", now)[eve], offeredTimes(eve, "express").length);
});

test("midnight closes 31 December and shares interval edges with 23:00", (t) => {
  const store = setup(t);
  assert.equal(store.book(request("23:30", "express", eve), now).outcome, "invalid");
  assert.equal(store.book(request("24:00", "vip", eve), now).outcome, "invalid");
  assert.equal(store.book(request("00:00", "express", eve), now).outcome, "invalid");
  assert.equal(store.book(request("23:00", "vip", eve), now).receipt.total, 29000);
  assert.equal(store.book(request("24:00", "express", eve), now).receipt.total, 32000);
  assert.equal(store.book(request("24:00", "khorovod", eve), now).outcome, "unavailable");
});

test("retry returns the same receipt; reject or expiry releases only pending holds", (t) => {
  const store = setup(t);
  const first = request();
  const { receipt } = store.book(first, now);
  assert.deepEqual(store.book(first, now + 1000), { outcome: "existing", receipt });
  assert.equal(store.book({ ...first, address: "Другой адрес" }, now).outcome, "duplicate");
  assert.equal(store.decide(receipt.id, "rejected", now).status, "rejected");
  assert.equal(store.decide(receipt.id, "confirmed", now).status, "rejected");
  const { receipt: second } = store.book(request(), now);
  assert.equal(store.decide(second.id, "confirmed", second.holdUntil).status, "expired");
  const { receipt: third } = store.book(request(), second.holdUntil);
  assert.equal(store.decide(third.id, "confirmed", second.holdUntil).status, "confirmed");
  assert.equal(store.book(request(), third.holdUntil).outcome, "unavailable");
});

test("a request two hours before the start is held for 30 minutes", (t) => {
  const store = setup(t);
  const start = phuketTimestamp(date, "16:00");
  const twoHours = 2 * 60 * 60_000;
  assert.equal(store.book(request(), start - twoHours + 1).outcome, "unavailable");
  const created = store.book(request(), start - twoHours);
  assert.equal(created.receipt.holdUntil, start - twoHours + 30 * 60_000);
  assert.equal(store.decide(created.receipt.id, "confirmed", start).status, "expired");
});

test("a second SQLite connection sees both the booking and the notification lease", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "phuket-bookings-"));
  const path = join(dir, "bookings.sqlite");
  const first = openBookingStore(path);
  const second = openBookingStore(path);
  t.after(() => {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { receipt } = first.book(request(), now);
  assert.equal(second.book(request(), now).outcome, "unavailable");
  const notification = second.nextNotification(now);
  assert.equal(notification.id, receipt.id);
  assert.equal(first.nextNotification(now), null);
  second.reschedule(notification.id, notification.lease, now + 5000);
  assert.equal(first.nextNotification(now + 4999), null);
  const retry = first.nextNotification(now + 5000);
  assert.equal(retry.attempts, 1);
  first.delivered(retry.id, retry.lease, now + 5000);
  assert.equal(second.nextNotification(now + 60_000), null);
});

test("public API validates data, rejects foreign origins and lists remaining times", async (t) => {
  t.mock.method(Date, "now", () => now);
  const api = createBookingApi(setup(t), null, "https://bookings.example/");
  const booking = request();
  assert.equal(
    (await api.handle(post("/api/bookings", booking, { Origin: "https://elsewhere.example" })))
      .status,
    403,
  );
  assert.equal((await api.handle(post("/api/bookings", { ...booking, address: "" }))).status, 400);
  const accepted = await api.handle(
    post("/api/bookings", { ...booking, total: 1 }, { Origin: "https://bookings.example" }),
  );
  assert.equal(accepted.status, 201);
  assert.equal((await accepted.json()).total, 10500);
  assert.equal((await api.handle(post("/api/bookings", booking))).status, 200);
  assert.equal((await api.handle(post("/api/bookings", request()))).status, 409);
  const slots = await api.handle(
    new Request(`http://localhost:3000/api/availability?date=${date}&program=khorovod`),
  );
  assert.equal(slots.headers.get("cache-control"), "no-store");
  const { times } = await slots.json();
  assert(!times.includes("16:00"));
  assert(times.includes("16:30"));
  const calendar = await api.handle(
    new Request("http://localhost:3000/api/calendar?program=khorovod"),
  );
  const { days } = await calendar.json();
  assert.equal(Object.keys(days).length, 22);
  assert.equal(days[date], times.length);
  assert.equal(
    (await api.handle(new Request("http://localhost:3000/api/calendar?program=x"))).status,
    400,
  );
  const legacy = request("00:00", "khorovod", newYear);
  const midnight = await api.handle(post("/api/bookings", legacy));
  assert.equal(midnight.status, 201);
  assert.equal((await midnight.json()).total, 40000);
  const eveSlots = await api.handle(
    new Request(`http://localhost:3000/api/availability?date=${eve}&program=express`),
  );
  assert(!(await eveSlots.json()).times.includes("24:00"));
});

test("Telegram notification retries; only the configured recipient can act on a booking", async (t) => {
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  const store = setup(t);
  let failed = false;
  const call = mock.fn(async (method) => {
    if (method === "sendMessage" && !failed) {
      failed = true;
      throw new Error("simulated offline");
    }
  });
  const bot = createTelegram(store, telegramConfig, call);
  const api = createBookingApi(store, bot);
  const { receipt } = store.book(request(), now);
  await bot.drain();
  await bot.drain();
  assert.equal(call.mock.callCount(), 1);
  clock += 15_000;
  await bot.drain();
  assert.equal(call.mock.callCount(), 2);
  const [method, message] = call.mock.calls[1].arguments;
  assert.equal(method, "sendMessage");
  assert.equal(message.chat_id, telegramConfig.chatId);
  assert.match(message.text, /Вилла в Камале/);
  assert.match(message.text, /ср, 30 декабря · 16:00 по Пхукету/);
  assert.deepEqual(
    message.reply_markup.inline_keyboard[0].map((button) => button.callback_data),
    [`confirmed:${receipt.id}`, `rejected:${receipt.id}`],
  );
  const hook = "/api/telegram/webhook";
  const auth = { "X-Telegram-Bot-Api-Secret-Token": telegramConfig.secret };
  assert.equal((await api.handle(post(hook, callback(receipt.id, "confirmed")))).status, 403);
  assert.equal(
    (await api.handle(post(hook, callback(receipt.id, "confirmed", "987654321"), auth))).status,
    200,
  );
  assert.equal(
    (
      await api.handle(
        post(hook, callback(receipt.id, "confirmed", telegramConfig.chatId, "987654321"), auth),
      )
    ).status,
    200,
  );
  assert(!store.available(date, "express").includes("16:00"));
  assert.equal((await api.handle(post(hook, callback(receipt.id, "rejected"), auth))).status, 200);
  assert.match(call.mock.calls.at(-1).arguments[1].text, /Заявка отклонена/);
  assert(store.available(date, "express").includes("16:00"));
});

test("one client may create three bookings an hour; retries and other clients are not limited", (t) => {
  const store = setup(t);
  const times = ["12:00", "13:00", "14:00", "15:00"];
  const first = request(times[0]);
  assert.equal(store.book(first, now, "client-a").outcome, "created");
  assert.equal(store.book(request(times[1]), now, "client-a").outcome, "created");
  assert.equal(store.book(request(times[2]), now, "client-a").outcome, "created");
  assert.equal(store.book(request(times[3]), now, "client-a").outcome, "limited");
  assert.equal(store.book(first, now + 1000, "client-a").outcome, "existing");
  assert.equal(store.book(request(times[3]), now, "client-b").outcome, "created");
  assert.equal(store.book(request("17:00"), now, null).outcome, "created");
  assert.equal(store.book(request("18:00"), now + 60 * 60_000, "client-a").outcome, "created");
});

test("personal fields are erased after the retention period and client keys after a day", (t) => {
  const store = setup(t);
  const { receipt } = store.book(request(), now, "client-a");
  assert.deepEqual(store.purge(now), { anonymized: 0, clients: 0 });
  assert.deepEqual(store.purge(now + 25 * 60 * 60_000), { anonymized: 0, clients: 1 });
  const visit = phuketTimestamp(date, "16:30");
  assert.deepEqual(store.purge(visit + 183 * 24 * 60 * 60_000 + 1), { anonymized: 1, clients: 0 });
  const kept = store.decide(receipt.id, "confirmed", now).booking;
  assert.equal(kept.name, "");
  assert.equal(kept.contact, "");
  assert.equal(kept.address, "");
  assert.equal(kept.notes, "");
  assert.equal(kept.selection.date, date);
  assert.equal(kept.selection.program, "khorovod");
  assert.deepEqual(store.purge(visit + 200 * 24 * 60 * 60_000), { anonymized: 0, clients: 0 });
});

test("the API rejects the honeypot and answers 429 when one address books too often", async (t) => {
  t.mock.method(Date, "now", () => now);
  const api = createBookingApi(setup(t), null, undefined, undefined, (req) =>
    req.headers.get("x-test-ip"),
  );
  const ip = { "X-Test-IP": "203.0.113.7" };
  assert.equal(
    (await api.handle(post("/api/bookings", { ...request(), website: "spam" }, ip))).status,
    400,
  );
  for (const time of ["12:00", "13:00", "14:00"]) {
    assert.equal((await api.handle(post("/api/bookings", request(time), ip))).status, 201);
  }
  const limited = await api.handle(post("/api/bookings", request("15:00"), ip));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, "rate_limited");
  const other = await api.handle(
    post("/api/bookings", request("15:00"), { "X-Test-IP": "198.51.100.2" }),
  );
  assert.equal(other.status, 201);
});
