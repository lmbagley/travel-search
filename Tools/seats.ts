/**
 * seats.ts — rank the seats on a checked seat map against your preference ladder.
 *
 * Exit and extra-legroom seats come, in this order, from the seat map itself when the
 * source marks them for every seat (`facts`), then from `seat_data` in your config keyed
 * by the map's cabin `layout`, then by its aircraft code. Bulkhead rows come from
 * `seat_data` only. Nothing here guesses a row: missing data makes the leg say "UNKNOWN"
 * and no seat climbs the ladder on it. Where the page and `seat_data` disagree, the page
 * wins (it is this flight's own map) and the seat line names the row, so the config can
 * be corrected.
 *
 * When the layout's `seat_data` lists its seats (`seats`), a seat the map shows but the list
 * lacks is left out of the counts and the ranking and named (`onLayout`); a list with no
 * entry for a row the map shows is not used. `extra_legroom_seats` gives extra legroom seat
 * by seat and beats `extra_legroom_rows`.
 *
 * An exit row makes exit seats only from each window to the first aisle inboard of it
 * (`outboardSeats`): on a twin-aisle row the centre section is not an exit seat.
 *
 * A "blocked" seat is held by the airline. Whether a traveller can pick it depends on the
 * airline and on why it is held, and the map says neither: on United, an elite traveller
 * could pick two held exit-row seats on one flight and none of the held exit-row seats on
 * another. So a blocked seat is listed (it can open up, which is what the seat monitor
 * watches for) but never counted as bookable.
 */

import type { Config } from "./painfulness.ts";
import type { CheckedSeat, CheckedSeatMap } from "./seatmap.ts";
import type { SeatPosition, SeatState } from "./seatmap-api.ts";

export interface SitableSeat {
  id: string;
  position: SeatPosition;
  exitRow: boolean | "unknown";
  extraLegroom: boolean | "unknown";
  bulkhead: boolean;
  state: SeatState;
  /** true only when state is "available". */
  bookable: boolean;
  openMiddleAdjacent: boolean;
  /** Rung of the preference ladder this seat meets; -1 = none ("would pick another flight"). */
  tier: number;
}

export interface LegSeatReality {
  leg: string; // "UA 1234 ORD-DEN"
  aircraft: string;
  cabin: string;
  open: number;
  occupied: number;
  blocked: number;
  sitable: SitableSeat[];
  exitRowsKnown: boolean;
  extraLegroomRowsKnown: boolean;
  /** Where the known facts came from: "page", or "seat_data <key>". */
  exitRowsFrom?: string;
  extraLegroomFrom?: string;
  /** The source's cabin layout, when it names one. */
  layout?: string;
  /** Page and seat_data disagreements, one line each. */
  notes?: string[];
  error?: string; // the fetch or check failed: named, never silent
}

export interface RowData {
  exitRows: number[];
  extraLegroomRows: number[];
  bulkheadRows: number[];
  exitRowsKnown: boolean;
  extraLegroomRowsKnown: boolean;
  /** The seat_data entry used: the layout, or the aircraft code. */
  key?: string;
  /** `seats`: row -> the seat letters this layout has, when the entry lists them. */
  seats?: Map<number, string>;
  /** `extra_legroom_seats`: extra legroom seat by seat; beats `extra_legroom_rows`. */
  extraLegroomSeats?: Set<string>;
}

interface SeatingPrefs {
  order: string[];
  wantOpenMiddle: boolean;
  bulkheadPreferred: boolean;
}

function prefs(cfg: Config): SeatingPrefs {
  const s = cfg.seating ?? {};
  return {
    order: Array.isArray(s.preference_order) ? (s.preference_order as string[]) : [],
    wantOpenMiddle: s.want_open_middle === true,
    // `mce_bulkhead_preferred` is the older name, still read.
    bulkheadPreferred: s.extra_legroom_bulkhead_preferred === true || s.mce_bulkhead_preferred === true,
  };
}

function nums(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
}

/** Row data for one airline from `seat_data`: the entry for the map's cabin layout when
 *  there is one, else the entry for its aircraft code. One code can cover layouts that
 *  number their rows differently, so a layout entry is never mixed with a code entry. */
export function rowDataFor(cfg: Config, airline: string, aircraftCode: string, layout?: string): RowData {
  const byAirline = cfg.seat_data?.[airline] ?? {};
  const key = layout !== undefined && byAirline[layout] ? layout : byAirline[aircraftCode] ? aircraftCode : undefined;
  const d = key ? byAirline[key]! : {};
  const exitRows = nums(d.exit_rows);
  const seats = seatList(d.seats);
  const legroomSeats = Array.isArray(d.extra_legroom_seats)
    ? new Set(d.extra_legroom_seats.filter((x): x is string => typeof x === "string").map((x) => x.trim().toUpperCase()))
    : undefined;
  const extraLegroomRows = legroomSeats ? [...new Set([...legroomSeats].map((id) => parseInt(id, 10)))] : nums(d.extra_legroom_rows);
  return {
    exitRows,
    extraLegroomRows,
    bulkheadRows: nums(d.bulkhead_rows),
    exitRowsKnown: exitRows.length > 0,
    extraLegroomRowsKnown: extraLegroomRows.length > 0,
    ...(key ? { key } : {}),
    ...(seats ? { seats } : {}),
    ...(legroomSeats?.size ? { extraLegroomSeats: legroomSeats } : {}),
  };
}

/** `seats: { 42: ABCJKL, ... }` -> row -> letters. Anything else is no list at all. */
function seatList(v: unknown): Map<number, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = new Map<number, string>();
  for (const [row, letters] of Object.entries(v)) {
    const r = Number(row);
    if (!Number.isInteger(r) || typeof letters !== "string" || !/^[A-Z]+$/i.test(letters)) return undefined;
    out.set(r, letters.toUpperCase());
  }
  return out.size ? out : undefined;
}

/**
 * The seats this map shows that its layout has. When the layout's seat_data lists its seats,
 * a seat the map shows but the list lacks does not exist on this aircraft (an airline grid
 * can print a full row where a partial row is fitted), so it is left out and named. A map row
 * the list has no entry for means the list is for another layout: nothing is left out.
 */
function onLayout(map: CheckedSeatMap, rows: RowData): { seats: CheckedSeat[]; note?: string } {
  if (!rows.seats) return { seats: map.seats };
  const listed = rows.seats;
  const unknownRows = [...new Set(map.seats.map((s) => s.row))].filter((r) => !listed.has(r)).sort((a, b) => a - b);
  if (unknownRows.length) {
    return { seats: map.seats, note: `seat_data ${rows.key} has no row ${unknownRows.join(", ")}: its seat list was not used` };
  }
  const absent = map.seats.filter((s) => !listed.get(s.row)!.includes(s.letter));
  if (!absent.length) return { seats: map.seats };
  const byRow = new Map<number, string>();
  for (const s of absent) byRow.set(s.row, (byRow.get(s.row) ?? "") + s.letter);
  const named = [...byRow].sort((a, b) => a[0] - b[0]).map(([r, l]) => `${r}${[...l].sort().join("")}`);
  return {
    seats: map.seats.filter((s) => !absent.includes(s)),
    note: `not on layout ${rows.key} per seat_data, left out: ${named.join(" ")}`,
  };
}

/** Everything the ladder needs to know about rows on one map: the page's own facts first,
 *  then seat_data. */
interface MapRows {
  rows: RowData;
  pageExit: boolean;
  pageLegroom: boolean;
  /** Seats that are exit seats when their row is an exit row. */
  outboard: Set<string>;
}

/**
 * Seats that count as exit seats when their row is an exit row: on each side, every seat
 * from the window to the first aisle inboard. That is the FAA's definition of an exit seat,
 * 14 CFR 121.585(a): "each seat in a row of seats through which passengers would have to
 * pass to gain access to an exit, from the first seat inboard of the exit to the first
 * aisle inboard of the exit". On a single aisle it is the whole row. On a twin aisle the
 * centre section is past the first aisle, so it is not: on a United 777 economy exit row,
 * A-C and J-L are the exit seats and D-G are ordinary extra-legroom seats. Seat letters
 * run left to right across a row; a row with no aisle seat is all outboard.
 */
export function outboardSeats(seats: CheckedSeat[]): Set<string> {
  const byRow = new Map<number, CheckedSeat[]>();
  for (const s of seats) byRow.set(s.row, [...(byRow.get(s.row) ?? []), s]);
  const out = new Set<string>();
  for (const row of byRow.values()) {
    row.sort((a, b) => a.letter.localeCompare(b.letter));
    const aisles = row.flatMap((s, i) => (s.position === "aisle" ? [i] : []));
    const first = aisles[0] ?? row.length;
    const last = aisles[aisles.length - 1] ?? -1;
    row.forEach((s, i) => {
      if (i <= first || i >= last) out.add(s.id);
    });
  }
  return out;
}

function mapRows(cfg: Config, map: CheckedSeatMap): MapRows {
  return {
    rows: rowDataFor(cfg, map.request.airline, map.aircraftCode, map.layout),
    pageExit: map.facts.includes("exitRow"),
    pageLegroom: map.facts.includes("extraLegroom"),
    outboard: outboardSeats(map.seats),
  };
}

/** Rows where the page and seat_data disagree, compared only on rows this map shows. */
function disagreements(map: CheckedSeatMap, m: MapRows): string[] {
  const shown = new Set(map.seats.map((s) => s.row));
  const notes: string[] = [];
  const check = (label: string, page: boolean, field: "exitRow" | "extraLegroom", known: boolean, listed: number[]) => {
    if (!page || !known) return;
    const marked = new Set(map.seats.filter((s) => s[field] === true).map((s) => s.row));
    const data = new Set(listed.filter((r) => shown.has(r)));
    const onlyPage = [...marked].filter((r) => !data.has(r)).sort((a, b) => a - b);
    const onlyData = [...data].filter((r) => !marked.has(r)).sort((a, b) => a - b);
    const key = `seat_data ${m.rows.key}`;
    if (onlyPage.length) notes.push(`page marks ${label} ${onlyPage.join(", ")} that ${key} does not list`);
    if (onlyData.length) notes.push(`${key} lists ${label} ${onlyData.join(", ")} that the page does not mark`);
  };
  check("exit row", m.pageExit, "exitRow", m.rows.exitRowsKnown, m.rows.exitRows);
  check("extra-legroom row", m.pageLegroom, "extraLegroom", m.rows.extraLegroomRowsKnown, m.rows.extraLegroomRows);
  return notes;
}

/**
 * The ladder rung a seat meets, from `seating.preference_order`, or -1. Rung names:
 * `exit_row_aisle|window`, `extra_legroom_aisle|window` (older name `mce_*`), and plain
 * `aisle` / `window`. Unknown row data never promotes a seat.
 */
export function ladderTier(order: string[], s: Omit<SitableSeat, "tier">): number {
  for (let i = 0; i < order.length; i++) {
    const p = order[i]!;
    const pos = p.endsWith("_aisle") || p === "aisle" ? "aisle" : p.endsWith("_window") || p === "window" ? "window" : undefined;
    if (pos && s.position !== pos) continue;
    if (p.startsWith("exit_row")) {
      if (s.exitRow === true) return i;
    } else if (p.startsWith("extra_legroom") || p.startsWith("mce")) {
      // Exit rows almost always carry extra legroom too, so an exit seat meets this rung.
      if (s.extraLegroom === true || s.exitRow === true) return i;
    } else if (pos && (p === "aisle" || p === "window")) {
      return i;
    }
  }
  return -1;
}

function toSitable(cfg: Config, m: MapRows, s: CheckedSeat, openMiddleAdjacent: boolean): SitableSeat {
  const { rows } = m;
  const base = {
    id: s.id,
    position: s.position,
    exitRow: m.pageExit
      ? s.exitRow === true && m.outboard.has(s.id)
      : rows.exitRowsKnown
        ? rows.exitRows.includes(s.row) && m.outboard.has(s.id)
        : ("unknown" as const),
    extraLegroom: m.pageLegroom
      ? s.extraLegroom === true
      : rows.extraLegroomSeats
        ? rows.extraLegroomSeats.has(s.id)
        : rows.extraLegroomRowsKnown
        ? rows.extraLegroomRows.includes(s.row)
        : ("unknown" as const),
    bulkhead: rows.bulkheadRows.includes(s.row),
    state: s.state,
    bookable: s.state === "available",
    openMiddleAdjacent,
  };
  return { ...base, tier: ladderTier(prefs(cfg).order, base) };
}

function middleNeighbourOpen(seat: CheckedSeat, byId: Map<string, CheckedSeat>): boolean {
  const near = [-1, 1].map((d) => byId.get(`${seat.row}${String.fromCharCode(seat.letter.charCodeAt(0) + d)}`));
  return near.some((n) => n !== undefined && n.position === "middle" && n.state === "available");
}

/** Every available or blocked seat on the map, laddered. Occupied seats are counted, not listed. */
export function legSeatReality(cfg: Config, full: CheckedSeatMap): LegSeatReality {
  const req = full.request;
  const fit = onLayout(full, rowDataFor(cfg, req.airline, full.aircraftCode, full.layout));
  const map: CheckedSeatMap = { ...full, seats: fit.seats };
  const m = mapRows(cfg, map);
  const want = prefs(cfg).wantOpenMiddle;
  const byId = new Map(map.seats.map((s) => [s.id, s]));
  const sitable = map.seats
    .filter((s) => s.state === "available" || s.state === "blocked")
    .map((s) => toSitable(cfg, m, s, want ? middleNeighbourOpen(s, byId) : false));
  const from = (page: boolean, known: boolean) => (page ? "page" : known ? `seat_data ${m.rows.key}` : undefined);
  const exitFrom = from(m.pageExit, m.rows.exitRowsKnown);
  const legroomFrom = from(m.pageLegroom, m.rows.extraLegroomRowsKnown);
  const notes = [...(fit.note ? [fit.note] : []), ...disagreements(map, m)];
  return {
    leg: `${req.airline} ${req.flightNumber} ${req.origin}-${req.destination}`,
    aircraft: map.aircraftName,
    cabin: req.cabin,
    open: map.seats.filter((s) => s.state === "available").length,
    occupied: map.seats.filter((s) => s.state === "occupied").length,
    blocked: map.seats.filter((s) => s.state === "blocked").length,
    sitable: rankSitable(cfg, sitable),
    exitRowsKnown: exitFrom !== undefined,
    extraLegroomRowsKnown: legroomFrom !== undefined,
    ...(exitFrom ? { exitRowsFrom: exitFrom } : {}),
    ...(legroomFrom ? { extraLegroomFrom: legroomFrom } : {}),
    ...(map.layout ? { layout: map.layout } : {}),
    ...(notes.length ? { notes } : {}),
  };
}

/** Ladder rung of one seat id whatever its state. Your own ticketed seat shows as occupied,
 *  so it is looked up directly. -1 when it is off the ladder or not on this map. */
export function tierForSeatId(cfg: Config, map: CheckedSeatMap, seatId: string): number {
  const want = seatId.trim().toUpperCase();
  const fitted: CheckedSeatMap = { ...map, seats: onLayout(map, rowDataFor(cfg, map.request.airline, map.aircraftCode, map.layout)).seats };
  const s = fitted.seats.find((x) => x.id === want);
  if (!s) return -1;
  return toSitable(cfg, mapRows(cfg, fitted), s, false).tier;
}

/** Ladder rung first; bulkhead first inside a rung when you prefer it; then an open middle beside you. */
export function rankSitable(cfg: Config, seats: SitableSeat[]): SitableSeat[] {
  const bulk = prefs(cfg).bulkheadPreferred;
  const key = (s: SitableSeat) => (s.tier === -1 ? 999 : s.tier);
  return [...seats].sort(
    (a, b) =>
      key(a) - key(b) ||
      Number(b.bookable) - Number(a.bookable) ||
      (bulk ? Number(b.bulkhead) - Number(a.bulkhead) : 0) ||
      Number(b.openMiddleAdjacent) - Number(a.openMiddleAdjacent),
  );
}

/** True when no BOOKABLE seat is on any rung. A blocked seat on a good rung does not count. */
export function noAcceptableSeat(seats: SitableSeat[]): boolean {
  return !seats.some((s) => s.tier >= 0 && s.bookable);
}

/** Short seat token for tables: `12C*` exit, `^` extra legroom, `b` bulkhead, `+` open middle,
 *  `(blo)` blocked (held: not counted as bookable, and never called unpickable), `~` off the ladder. */
export function seatToken(s: SitableSeat): string {
  return (
    `${s.id}${s.exitRow === true ? "*" : s.extraLegroom === true ? "^" : ""}${s.bulkhead ? "b" : ""}` +
    `${s.openMiddleAdjacent ? "+" : ""}${s.bookable ? "" : `(${s.state.slice(0, 3)})`}${s.tier < 0 ? "~" : ""}`
  );
}

export const SEAT_LEGEND =
  "legend: * exit row  ^ extra legroom  b bulkhead  + adjacent middle open  (blo) blocked: held, not counted as bookable (may open to you on the airline site)  ~ off your ladder\n" +
  "        (exit and extra-legroom seats come from the seat map when it marks them, else seat_data in your config; never guessed)";
