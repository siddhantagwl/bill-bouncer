/**
 * The seed generator is deterministic, and the files in the repo are exactly what it produces
 * (so nobody edits src/data, evals/data or public/bills by hand, and nobody forgets `npm run seed`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSeedData, type SeedFile } from "./build";

function bytesOf(file: SeedFile): Buffer {
  return typeof file.contents === "string" ? Buffer.from(file.contents, "utf8") : Buffer.from(file.contents);
}

describe("npm run seed", () => {
  it("produces byte-identical output twice, matching the committed files", async () => {
    const first = await buildSeedData();
    const second = await buildSeedData();
    expect(second.files.map((f) => f.path)).toEqual(first.files.map((f) => f.path));
    for (const [index, file] of first.files.entries()) {
      expect(bytesOf(second.files[index]).equals(bytesOf(file)), file.path).toBe(true);
      const onDisk = readFileSync(path.join(process.cwd(), file.path));
      expect(onDisk.equals(bytesOf(file)), `${file.path} is out of date: run npm run seed`).toBe(true);
    }
  }, 60_000);
});
