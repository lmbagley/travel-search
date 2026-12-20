/** Config loading. Every path and value here is made up. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "./config.ts";
import { CFG } from "./test-helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "ts-config-"));
const cfgPath = join(dir, "config.yaml");
const yaml = (extra: Record<string, unknown>) => JSON.stringify({ ...CFG, ...extra });

describe("seat_data_files", () => {
  writeFileSync(join(dir, "gen.yaml"), JSON.stringify({ UA: { "W9-1": { seats: { 30: "ABCJKL" }, exit_rows: [30], source: "generated" }, W8: { exit_rows: [12] } } }));

  test("a file is merged field by field, and the config's own fields win", () => {
    const c = parseConfig(yaml({ seat_data: { UA: { "W9-1": { exit_rows: [31] } } }, seat_data_files: ["gen.yaml"] }), cfgPath);
    expect(c.seat_data!.UA!["W9-1"]).toEqual({ seats: { 30: "ABCJKL" }, exit_rows: [31], source: "generated" });
    expect(c.seat_data!.UA!.W8).toEqual({ exit_rows: [12] });
  });

  test("works with no seat_data of its own", () => {
    const c = parseConfig(yaml({ seat_data_files: [join(dir, "gen.yaml")] }), cfgPath);
    expect(c.seat_data!.UA!["W9-1"]!.exit_rows).toEqual([30]);
  });

  test("a missing file is a config error naming it", () => {
    expect(() => parseConfig(yaml({ seat_data_files: ["nope.yaml"] }), cfgPath)).toThrow(/seat_data_files: cannot read .*nope\.yaml/);
  });

  test("a file not shaped like seat_data is refused", () => {
    writeFileSync(join(dir, "bad.yaml"), JSON.stringify({ UA: [1, 2] }));
    expect(() => parseConfig(yaml({ seat_data_files: ["bad.yaml"] }), cfgPath)).toThrow(/not shaped like seat_data/);
  });

  test("a non-list is refused", () => {
    expect(() => parseConfig(yaml({ seat_data_files: "gen.yaml" }), cfgPath)).toThrow(/must be a list/);
  });
});
