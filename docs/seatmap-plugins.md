# Seat-map plug-ins

travel-search ships no seat-map reader. Seat maps come from a **plug-in**: one TypeScript
module, kept wherever you like, that the config points at. The plug-in reads a source you
have access to and hands back plain data; travel-search checks that data and does all the
ranking.

## Wiring one up

```yaml
sources:
  seatmap:
    enabled: true
    module: ~/src/my-seatmap-plugin/provider.ts
    options: {}          # handed to the plug-in untouched
    cabins: [Y, F]       # cabin letters 'decide' reads
```

Then `travel.ts doctor` should print `seat maps  OK  <name>`.

## Writing one

The whole contract is `Tools/seatmap-api.ts`: types and one constant, no imports. Copy it
into your plug-in repo, then export a factory:

```ts
import { SEATMAP_API_VERSION, type CreateProvider } from "./seatmap-api.ts";

export const createProvider: CreateProvider = (ctx) => ({
  apiVersion: SEATMAP_API_VERSION,
  name: "my-source",
  async seatMap(req) {
    const tab = await ctx.browser.open(urlFor(req));
    const html = await ctx.browser.read(tab, (h) => h.includes("seat-grid"));
    return { request: req, aircraftName: "...", aircraftCode: "...", seats: parse(html) };
  },
  // optional: async availability(req) { ... },
  // optional: async check() { return { ok: true, status: "ok", detail: "signed in" }; },
});
```

What you get in `ctx`:

| Field | Use |
|---|---|
| `browser` | The same real-browser driver Google Flights uses. Paced, serial, and locked so two travel-search processes never drive it at once. |
| `options` | `sources.seatmap.options` from the config. |
| `resolveSecret(ref)` | Turns `env:NAME`, `op://vault/item/field` or a file path into its value. |

## What travel-search checks, and refuses

| You return | Checked |
|---|---|
| `apiVersion` | Must equal travel-search's `SEATMAP_API_VERSION`, or the plug-in is not loaded. |
| `seats` | At least one. Every id like `12A`, no duplicates. State is exactly `available`, `occupied` or `blocked`. |
| seat position | Give `position` (`window`/`aisle`/`middle`) or an `x` drawing coordinate; positions are derived from `x` by column (each seat letter at its median `x` across the cabin), so a short row keeps its columns. Ids like `08A` are read as `8A`. Twin-aisle cabins need `position`. |
| `aircraftCode` | Required. It keys `seat_data` in the user's config, so print it the way the source does. |
| `layout` | Optional: the exact cabin layout when the page names one (letters, digits, `-`). `seat_data` is looked up by layout first, then by `aircraftCode`, because one code can cover layouts numbered differently. |
| `facts`, `exitRow`, `extraLegroom` | Optional. List a fact in `facts` only when the page states it for **every** seat on the map; each seat then carries it as `true` or `false` (absent means `false`). A seat fact not listed in `facts`, or a non-boolean one, is refused. A listed fact beats `seat_data`; when they disagree the seat line names the row. |
| `operatingAirline` | Optional, on an availability segment: the airline that flies a codeshare leg, when the source names it (two characters). `decide` then reads no seat map for that leg and says which airline's number to use. |
| availability | Dates `YYYY-MM-DD`, times `HH:MM` 24h local, fare-class counts 0–9, and `complete: false` only with a `note` saying why. |

Anything else is an error naming the seat or field. Nothing is dropped quietly, and a
seat with an unknown state is never guessed into one of the three.

## Rules for plug-in authors

- **Read only.** A plug-in reads seat maps and availability. It never books, holds or
  changes anything.
- **Facts come from the page.** Send `exitRow` or `extraLegroom` only when the source
  marks them. Never infer them from row numbers, seat pitch or another flight.
- **Blocked means held.** Report what the source shows. A held seat may or may not be
  open to a given traveller (it depends on the airline and why it is held, which maps do
  not say), so travel-search lists `blocked` seats but never counts them as bookable.
- **Mark exit rows by row.** travel-search applies the FAA definition of an exit seat
  (14 CFR 121.585(a)): from each window to the first aisle inboard. On a twin-aisle row
  the centre section is not an exit seat, so send `exitRow` on every seat of the row and
  give each seat its `position`; the core keeps only the outboard seats.
- **Say "logged out" separately.** If your source needs a login, make `check()` return
  `status: "logged-out"` so `doctor` tells the user what to do.
- **Respect the source's terms.** Some seat-map services forbid automated access. That is
  between you and the service; this repo stays neutral and ships no reader.
