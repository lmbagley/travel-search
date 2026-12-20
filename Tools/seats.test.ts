/**
 * Seat ladder and seat-map checks. Every flight, seat and row here is made up.
 *
 * Regressions this suite pins, and where:
 *   - "blocked seat shown as a top pick"                    -> "blocked seats are listed but never bookable"
 *                                                             and decide.test.ts "a seat's state is never hidden"
 *   - "status assumed to unlock blocked seats"              -> "no status makes a blocked seat bookable"
 *   - "unknown exit rows promoted a seat"                  -> "missing row data never promotes a seat"
 *   - "four ticketed seats decode to their rungs"          -> "every rung decodes" (a sweep, not four hand-picked seats)
 */

import { describe, expect, test } from "bun:test";
import { checkSeatMap, derivePositions, type CheckedSeat } from "./seatmap.ts";
import type { SeatMapRequest } from "./seatmap-api.ts";
import { ladderTier, legSeatReality, noAcceptableSeat, rankSitable, seatToken, tierForSeatId } from "./seats.ts";
import { CFG } from "./test-helpers.ts";
import type { Config } from "./painfulness.ts";

const REQ: SeatMapRequest = { airline: "UA", flightNumber: "1234", origin: "ORD", destination: "DEN", date: "2027-03-10", cabin: "Y" };

// A 3-3 cabin drawn with an aisle gap between C and D.
const X: Record<string, number> = { A: 100, B: 160, C: 220, D: 400, E: 460, F: 520 };

const cfg: Config = {
  ...CFG,
  seating: {
    preference_order: ["exit_row_aisle", "exit_row_window", "extra_legroom_aisle", "extra_legroom_window"],
    want_open_middle: true,
    extra_legroom_bulkhead_preferred: true,
  },
  seat_data: { UA: { "739": { exit_rows: [20, 21], extra_legroom_rows: [7, 8, 20, 21], bulkhead_rows: [7] } } },
};

/** Seats you name get those states; every other seat in the same rows is drawn occupied,
 *  so geometry (and so window/aisle/middle) is a full 3-3 row, as on a real map. */
function map(states: Record<string, string>, c: Config = cfg, code = "739") {
  const all: Record<string, string> = {};
  for (const id of Object.keys(states)) for (const l of "ABCDEF") all[`${id.slice(0, -1)}${l}`] = "occupied";
  Object.assign(all, states);
  const seats = Object.entries(all).map(([id, state]) => ({ id, state, x: X[id.slice(-1)]! }));
  return checkSeatMap({ request: REQ, aircraftName: "Boeing 737-900", aircraftCode: code, seats }, REQ, "test");
}

describe("seat-map checks", () => {
  test("positions are derived from drawing geometry when the source omits them", () => {
    const m = map({ "12A": "available", "12B": "available", "12C": "available", "12D": "available", "12E": "available", "12F": "available" });
    const pos = Object.fromEntries(m.seats.map((s) => [s.id, s.position]));
    expect(pos).toEqual({ "12A": "window", "12B": "middle", "12C": "aisle", "12D": "aisle", "12E": "middle", "12F": "window" });
  });

  test("a 2-2 row and a lone seat both classify", () => {
    const seats = [
      { id: "3A", state: "available", x: 10 },
      { id: "3B", state: "available", x: 60 },
      { id: "3C", state: "available", x: 200 },
      { id: "3D", state: "available", x: 250 },
      { id: "4A", state: "available", x: 10 },
    ] as const;
    const m = checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "x", seats: [...seats] }, REQ, "t");
    expect(m.seats.map((s) => s.position)).toEqual(["window", "aisle", "aisle", "window", "window"]);
  });

  test("a position the source gave is kept, not re-derived", () => {
    const m = checkSeatMap(
      { request: REQ, aircraftName: "x", aircraftCode: "x", seats: [{ id: "5A", state: "available", position: "aisle" }] },
      REQ,
      "t",
    );
    expect(m.seats[0]!.position).toBe("aisle");
  });

  test("zero seats is rejected, never ranked", () => {
    expect(() => checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "739", seats: [] }, REQ, "src")).toThrow(/zero seats/);
  });

  test("an unknown seat state is rejected with the seat named", () => {
    expect(() => map({ "12A": "reserved-for-crew" })).toThrow(/seat 12A has state "reserved-for-crew"/);
  });

  test("a seat with neither position nor x is rejected", () => {
    expect(() =>
      checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "x", seats: [{ id: "5A", state: "available" }] }, REQ, "t"),
    ).toThrow(/neither a position nor an x/);
  });

  test("bad and duplicate seat ids are rejected", () => {
    expect(() => map({ "A12": "available" })).toThrow(/bad seat id/);
    expect(() =>
      checkSeatMap(
        { request: REQ, aircraftName: "x", aircraftCode: "x", seats: [{ id: "5A", state: "available", x: 1 }, { id: "5a", state: "occupied", x: 1 }] },
        REQ,
        "t",
      ),
    ).toThrow(/appears twice/);
  });

  test("missing aircraft code is rejected", () => {
    expect(() => checkSeatMap({ request: REQ, aircraftName: "x", seats: [{ id: "5A", state: "available", x: 1 }] }, REQ, "t")).toThrow(/aircraftCode/);
  });

  test("a short row keeps its columns: a missing F seat does not make E a window (live A321, 2026-11-24)", () => {
    const seats = [
      ...["9", "11"].flatMap((r) => "ABCDEF".split("").map((l) => ({ id: `${r}${l}`, state: "occupied", x: X[l]! }))),
      ...("ABCDE".split("").map((l) => ({ id: `10${l}`, state: "available", x: X[l]! }))),
    ];
    const m = checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "321", seats }, REQ, "t");
    const pos = Object.fromEntries(m.seats.map((s) => [s.id, s.position]));
    expect([pos["10A"], pos["10B"], pos["10C"], pos["10D"], pos["10E"]]).toEqual(["window", "middle", "aisle", "aisle", "middle"]);
    for (const l of "ABCDEF") expect(new Set(m.seats.filter((s) => s.letter === l).map((s) => s.position)).size).toBe(1);
  });

  test("zero-padded seat ids are read as the airline prints them, and count as the same seat", () => {
    const m = checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "321", seats: [{ id: "08C", state: "available", x: 1 }, { id: "8D", state: "available", x: 9 }] }, REQ, "t");
    expect(m.seats.map((s) => s.id)).toEqual(["8C", "8D"]);
    expect(() => checkSeatMap({ request: REQ, aircraftName: "x", aircraftCode: "321", seats: [{ id: "08C", state: "available", x: 1 }, { id: "8C", state: "available", x: 1 }] }, REQ, "t")).toThrow(/8C appears twice/);
  });

  test("derivePositions leaves given positions alone", () => {
    const seats: CheckedSeat[] = [{ id: "1A", row: 1, letter: "A", state: "available", position: "middle" }];
    derivePositions(seats, [{ id: "1A", state: "available", position: "middle" }]);
    expect(seats[0]!.position).toBe("middle");
  });
});

describe("the ladder", () => {
  const states = { "20A": "available", "20B": "available", "20C": "blocked", "20D": "occupied", "21C": "available", "21B": "occupied" };

  test("blocked seats are listed but never bookable", () => {
    const r = legSeatReality(cfg, map(states));
    const blocked = r.sitable.find((s) => s.id === "20C")!;
    expect(blocked.bookable).toBe(false);
    expect(r.sitable.map((s) => s.id)).not.toContain("20D"); // occupied: counted, not listed
    for (const s of r.sitable) expect(s.bookable).toBe(s.state === "available");
    expect([r.open, r.occupied, r.blocked]).toEqual([3, 8, 1]);
  });

  test("no status makes a blocked seat bookable", () => {
    for (const status of [undefined, "1K", "Global Services", "top-tier"]) {
      const c: Config = { ...cfg, traveler: { programs: [{ airline: "UA", status }] } };
      expect(legSeatReality(c, map(states)).sitable.find((s) => s.id === "20C")!.bookable).toBe(false);
    }
  });

  test("your own seat's rung is found whatever its state", () => {
    const m = map(states);
    expect(tierForSeatId(cfg, m, "20D")).toBe(0); // exit row aisle, shown occupied because you hold it
    expect(tierForSeatId(cfg, m, " 20d ")).toBe(0);
    expect(tierForSeatId(cfg, m, "99Z")).toBe(-1);
  });

  test("exit rows come from seat_data; missing data reads UNKNOWN", () => {
    const r = legSeatReality(cfg, map(states));
    expect(r.exitRowsKnown).toBe(true);
    expect(r.sitable.find((s) => s.id === "20C")!.exitRow).toBe(true);
    const none = legSeatReality(cfg, map(states, cfg, "320")); // no seat_data for this aircraft
    expect(none.exitRowsKnown).toBe(false);
    expect(none.extraLegroomRowsKnown).toBe(false);
    expect(none.sitable.find((s) => s.id === "20C")!.exitRow).toBe("unknown");
  });

  test("missing row data never promotes a seat", () => {
    const none = legSeatReality(cfg, map(states, cfg, "320"));
    expect(none.sitable.every((s) => s.tier === -1)).toBe(true);
    expect(noAcceptableSeat(none.sitable)).toBe(true);
    expect(noAcceptableSeat(legSeatReality(cfg, map(states)).sitable)).toBe(false);
  });

  test("a blocked seat on a good rung does not count as acceptable", () => {
    const r = legSeatReality(cfg, map({ "20C": "blocked", "20B": "available", "20D": "occupied" }));
    expect(r.sitable.some((s) => s.tier >= 0)).toBe(true);
    expect(noAcceptableSeat(r.sitable)).toBe(true);
  });

  test("extra-legroom aisle outranks window; bulkhead first inside the rung", () => {
    const r = legSeatReality(cfg, map({ "8C": "available", "7C": "available", "7A": "available", "9B": "available" }));
    expect(r.sitable.map((s) => s.id)).toEqual(["7C", "8C", "7A", "9B"]);
    expect(r.sitable[0]!.tier).toBe(2);
    expect(r.sitable[2]!.tier).toBe(3);
    expect(r.sitable[3]!.tier).toBe(-1); // middle in a plain row
  });

  test("an available seat sorts before a blocked one on the same rung", () => {
    const r = legSeatReality(cfg, map({ "20C": "blocked", "21D": "available" }));
    expect(r.sitable.map((s) => s.id)).toEqual(["21D", "20C"]);
  });

  test("older mce_* rung names still match", () => {
    const old: Config = { ...cfg, seating: { preference_order: ["mce_aisle", "mce_window"], mce_bulkhead_preferred: true } };
    const r = legSeatReality(old, map({ "8C": "available", "7C": "available", "8A": "available" }));
    expect(r.sitable.map((s) => [s.id, s.tier])).toEqual([["7C", 0], ["8C", 0], ["8A", 1]]);
  });

  test("every rung decodes: a sweep over row type and seat position", () => {
    const order = ["exit_row_aisle", "exit_row_window", "extra_legroom_aisle", "extra_legroom_window", "aisle", "window"];
    const expected: Record<string, Record<string, number>> = {
      exit: { aisle: 0, window: 1, middle: -1 },
      legroom: { aisle: 2, window: 3, middle: -1 },
      plain: { aisle: 4, window: 5, middle: -1 },
      unknown: { aisle: 4, window: 5, middle: -1 },
    };
    for (const [kind, byPos] of Object.entries(expected)) {
      for (const [position, tier] of Object.entries(byPos)) {
        const exitRow = kind === "exit" ? true : kind === "unknown" ? "unknown" : false;
        const extraLegroom = kind === "exit" || kind === "legroom" ? true : kind === "unknown" ? "unknown" : false;
        const s = { id: "1A", position: position as "aisle", exitRow, extraLegroom, bulkhead: false, state: "available" as const, bookable: true, openMiddleAdjacent: false };
        expect([kind, position, ladderTier(order, s as never)]).toEqual([kind, position, tier]);
      }
    }
  });

  test("an open middle beside you is measured within your block", () => {
    const r = legSeatReality(cfg, map(states));
    expect(r.sitable.find((s) => s.id === "20C")!.openMiddleAdjacent).toBe(true); // 20B open
    expect(r.sitable.find((s) => s.id === "21C")!.openMiddleAdjacent).toBe(false); // 21B taken
  });

  test("seat tokens carry the state of a blocked seat", () => {
    const r = legSeatReality(cfg, map({ "7C": "blocked" }));
    expect(seatToken(r.sitable[0]!)).toBe("7C^b(blo)");
    expect(rankSitable(cfg, [])).toEqual([]);
  });
});

// ── travel-search 1.4.0: facts the seat map states itself, and cabin layouts ──

/** A made-up 3-3 map where the source marks some rows' seats as exit rows. */
function factMap(opts: { rows: number[]; exit?: number[]; legroom?: number[]; facts?: string[]; layout?: string; code?: string }) {
  const seats = opts.rows.flatMap((r) =>
    [..."ABCDEF"].map((l) => ({
      id: `${r}${l}`,
      state: "available",
      x: X[l]!,
      ...(opts.facts?.includes("exitRow") ? { exitRow: (opts.exit ?? []).includes(r) } : {}),
      ...(opts.facts?.includes("extraLegroom") ? { extraLegroom: (opts.legroom ?? []).includes(r) } : {}),
    })),
  );
  return checkSeatMap(
    { request: REQ, aircraftName: "Test 1", aircraftCode: opts.code ?? "739", seats, ...(opts.facts ? { facts: opts.facts } : {}), ...(opts.layout ? { layout: opts.layout } : {}) } as never,
    REQ,
    "test",
  );
}

describe("seat facts: what a seat map may state", () => {
  test("a map without layout or facts checks exactly as before", () => {
    const m = factMap({ rows: [20] });
    expect(m.facts).toEqual([]);
    expect(m.layout).toBeUndefined();
    expect(m.seats[0]!.exitRow).toBeUndefined();
  });

  test("a listed fact is true or false on every seat; absent means false", () => {
    const raw = { request: REQ, aircraftName: "x", aircraftCode: "x", facts: ["exitRow"], seats: [{ id: "20A", state: "available", x: 1, exitRow: true }, { id: "21A", state: "available", x: 1 }] };
    const m = checkSeatMap(raw as never, REQ, "t");
    expect(m.seats.map((s) => s.exitRow)).toEqual([true, false]);
  });

  test("a seat fact the map does not list in facts is refused", () => {
    const raw = { request: REQ, aircraftName: "x", aircraftCode: "x", seats: [{ id: "20A", state: "available", x: 1, exitRow: true }] };
    expect(() => checkSeatMap(raw as never, REQ, "t")).toThrow(/does not list "exitRow" in facts/);
  });

  test("a non-boolean fact, an unknown fact name or a malformed layout is refused", () => {
    const base = { request: REQ, aircraftName: "x", aircraftCode: "x" };
    expect(() => checkSeatMap({ ...base, facts: ["exitRow"], seats: [{ id: "20A", state: "available", x: 1, exitRow: "yes" }] } as never, REQ, "t")).toThrow(/must be true or false/);
    expect(() => checkSeatMap({ ...base, facts: ["wing"], seats: [{ id: "20A", state: "available", x: 1 }] } as never, REQ, "t")).toThrow(/allowed: exitRow, extraLegroom/);
    for (const layout of ["", "73 8", "a/b", 7]) {
      expect(() => checkSeatMap({ ...base, layout, seats: [{ id: "20A", state: "available", x: 1 }] } as never, REQ, "t")).toThrow(/layout/);
    }
    expect(checkSeatMap({ ...base, layout: "738-1", seats: [{ id: "20A", state: "available", x: 1 }] } as never, REQ, "t").layout).toBe("738-1");
  });
});

describe("row facts: page, then seat_data by layout, then by code", () => {
  const c: Config = {
    ...cfg,
    seat_data: {
      UA: {
        "739": { exit_rows: [20, 21], extra_legroom_rows: [7, 8] },
        "73X-1": { exit_rows: [30, 31], extra_legroom_rows: [9] },
      },
    },
  };
  const exitIds = (r: ReturnType<typeof legSeatReality>) => [...new Set(r.sitable.filter((s) => s.exitRow === true).map((s) => Number(s.id.slice(0, -1))))].sort((a, b) => a - b);

  test("the page's own exit marks win and say so", () => {
    const r = legSeatReality(c, factMap({ rows: [20, 21, 22, 23], facts: ["exitRow"], exit: [22, 23] }));
    expect(exitIds(r)).toEqual([22, 23]);
    expect(r.exitRowsFrom).toBe("page");
    expect(r.extraLegroomFrom).toBe("seat_data 739"); // not stated by the page: falls back
  });

  test("a layout entry beats the aircraft-code entry, and is never mixed with it", () => {
    const r = legSeatReality(c, factMap({ rows: [20, 30], layout: "73X-1" }));
    expect(exitIds(r)).toEqual([30]);
    expect(r.exitRowsFrom).toBe("seat_data 73X-1");
    expect(r.layout).toBe("73X-1");
  });

  test("a layout with no entry falls back to the aircraft code", () => {
    const r = legSeatReality(c, factMap({ rows: [20, 30], layout: "73Y-2" }));
    expect(exitIds(r)).toEqual([20]);
    expect(r.exitRowsFrom).toBe("seat_data 739");
  });

  test("nothing from page or seat_data reads UNKNOWN and promotes no seat", () => {
    const r = legSeatReality(c, factMap({ rows: [20], code: "320" }));
    expect(r.exitRowsKnown).toBe(false);
    expect(r.exitRowsFrom).toBeUndefined();
    expect(r.sitable.every((s) => s.exitRow === "unknown" && s.tier === -1)).toBe(true);
  });

  test("a page that marks no exit row on this map is known, not unknown", () => {
    const r = legSeatReality(c, factMap({ rows: [1, 2], code: "320", facts: ["exitRow"] }));
    expect(r.exitRowsKnown).toBe(true);
    expect(r.sitable.every((s) => s.exitRow === false)).toBe(true);
  });

  test("page and seat_data disagreeing names the rows, on rows this map shows only", () => {
    const r = legSeatReality(c, factMap({ rows: [20, 21, 23], facts: ["exitRow"], exit: [21, 23] }));
    expect(r.notes).toEqual([
      "page marks exit row 23 that seat_data 739 does not list",
      "seat_data 739 lists exit row 20 that the page does not mark",
    ]);
    expect(exitIds(r)).toEqual([21, 23]); // the page wins
    expect(legSeatReality(c, factMap({ rows: [20, 21], facts: ["exitRow"], exit: [20, 21] })).notes).toBeUndefined();
  });

  test("page facts feed the ladder: an exit-row aisle seat is rung 1", () => {
    const r = legSeatReality(c, factMap({ rows: [40, 41], code: "320", facts: ["exitRow"], exit: [41] }));
    expect(r.sitable[0]!.id).toBe("41C");
    expect(r.sitable[0]!.tier).toBe(0);
  });

  test("your own seat's rung uses the page's facts too", () => {
    const m = factMap({ rows: [40, 41], code: "320", facts: ["exitRow"], exit: [41] });
    expect(tierForSeatId(c, m, "41D")).toBe(0);
    expect(tierForSeatId(c, m, "40D")).toBe(-1);
  });
});

describe("exit seats: window to the first aisle inboard (14 CFR 121.585)", () => {
  // Made-up twin-aisle rows, drawn: 3-4-3 is A B C | D E F G | J K L, and a 3-3-3 row
  // whose centre seats are listed by the source although nothing is drawn there.
  // Positions are given, as a seat-map plug-in gives them: the core derives only one aisle from x.
  const AISLE = new Set(["C", "D", "G", "J"]);
  const WINDOW = new Set(["A", "L"]);
  const pos = (l: string) => (AISLE.has(l) ? "aisle" : WINDOW.has(l) ? "window" : "middle");
  const wide = (letters: string, exit: number[], facts = true) =>
    checkSeatMap(
      {
        request: REQ,
        aircraftName: "Test wide",
        aircraftCode: "W1",
        ...(facts ? { facts: ["exitRow"] } : {}),
        seats: [20, 21].flatMap((r) =>
          [...letters].map((l) => ({ id: `${r}${l}`, state: "available", position: pos(l), ...(facts ? { exitRow: exit.includes(r) } : {}) })),
        ),
      } as never,
      REQ,
      "test",
    );
  const exitSeats = (r: ReturnType<typeof legSeatReality>, row: number) =>
    r.sitable.filter((s) => s.exitRow === true && s.id.startsWith(String(row))).map((s) => s.id.slice(-1)).sort().join("");

  test("on a 3-4-3 exit row the centre section is not an exit seat", () => {
    const r = legSeatReality(cfg, wide("ABCDEFGJKL", [20]));
    expect(exitSeats(r, 20)).toBe("ABCJKL");
    expect(exitSeats(r, 21)).toBe("");
    expect(r.sitable.find((s) => s.id === "20D")!.tier).toBe(-1); // a centre aisle seat climbs no exit rung
    expect(r.sitable.find((s) => s.id === "20C")!.tier).toBe(0);
  });

  test("seat_data exit rows follow the same rule", () => {
    const c: Config = { ...cfg, seat_data: { UA: { W1: { exit_rows: [21] } } } };
    const r = legSeatReality(c, wide("ABCDEFGJKL", [], false));
    expect(r.exitRowsFrom).toBe("seat_data W1");
    expect(exitSeats(r, 21)).toBe("ABCJKL");
  });

  test("a single-aisle exit row stays whole", () => {
    const r = legSeatReality(cfg, factMap({ rows: [20], facts: ["exitRow"], exit: [20] }));
    expect(exitSeats(r, 20)).toBe("ABCDEF");
  });

  test("a row with no centre seats keeps both sides as exit seats", () => {
    const r = legSeatReality(cfg, wide("ABCJKL", [20]));
    expect(exitSeats(r, 20)).toBe("ABCJKL");
  });
});

describe("seat lists: the seats a layout has", () => {
  // Made-up 3-3-3 rows 30 and 31; the source prints every row full, as an airline grid can.
  const AISLE = new Set(["C", "D", "F", "J"]);
  const pos = (l: string) => (AISLE.has(l) ? "aisle" : l === "A" || l === "L" ? "window" : "middle");
  const grid = (states: Record<string, string> = {}, layout = "W9-1") =>
    checkSeatMap(
      {
        request: REQ,
        aircraftName: "Test wide",
        aircraftCode: "W9",
        layout,
        seats: [30, 31].flatMap((r) =>
          [..."ABCDEFJKL"].map((l) => ({ id: `${r}${l}`, state: states[`${r}${l}`] ?? "occupied", position: pos(l) })),
        ),
      } as never,
      REQ,
      "test",
    );
  const withList = (entry: Record<string, unknown>): Config => ({ ...cfg, seat_data: { UA: { "W9-1": entry } } });

  test("a seat the list lacks is not counted, not ranked, and is named", () => {
    const c = withList({ seats: { 30: "ABCDEFJKL", 31: "ABCJKL" }, exit_rows: [31] });
    const r = legSeatReality(c, grid({ "31D": "available", "31A": "available" }));
    expect(r.open + r.occupied + r.blocked).toBe(15);
    expect(r.open).toBe(1);
    expect(r.sitable.map((s) => s.id)).toEqual(["31A"]);
    expect(r.notes).toContain("not on layout W9-1 per seat_data, left out: 31DEF");
  });

  test("a list with no entry for a row the map shows is not used, and says so", () => {
    const c = withList({ seats: { 30: "ABCJKL" } });
    const r = legSeatReality(c, grid());
    expect(r.occupied).toBe(18);
    expect(r.notes?.[0]).toBe("seat_data W9-1 has no row 31: its seat list was not used");
  });

  test("a malformed list is no list: nothing is left out", () => {
    const r = legSeatReality(withList({ seats: { 30: "AB C" } }), grid());
    expect(r.occupied).toBe(18);
    expect(r.notes).toBeUndefined();
  });

  test("your own seat on a row the layout lacks has no rung", () => {
    const c = withList({ seats: { 30: "ABCDEFJKL", 31: "ABCJKL" }, exit_rows: [31] });
    expect(tierForSeatId(c, grid(), "31E")).toBe(-1);
    expect(tierForSeatId(c, grid(), "31C")).toBe(0);
  });

  test("extra_legroom_seats beats extra_legroom_rows, seat by seat", () => {
    const c = withList({ extra_legroom_seats: ["30A", "30B", "30C"], extra_legroom_rows: [31] });
    const r = legSeatReality(c, grid({ "30A": "available", "30D": "available", "31A": "available" }));
    const leg = (id: string) => r.sitable.find((s) => s.id === id)!.extraLegroom;
    expect(leg("30A")).toBe(true);
    expect(leg("30D")).toBe(false);
    expect(leg("31A")).toBe(false);
    expect(r.extraLegroomFrom).toBe("seat_data W9-1");
  });
});
