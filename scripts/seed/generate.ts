/**
 * `npm run seed`: regenerates the seed data and writes it into the repo (run from the repo root).
 *
 *   src/data/{vendors,purchase-orders,deliveries,past-bills,inbox}.json   app data (bundled)
 *   public/bills/bill-01.pdf .. bill-08.pdf                               inbox PDFs for the browser
 *   evals/data/{labeled,clean-month}.json                                 eval sets (not bundled)
 *
 * Deterministic: running it twice produces byte-identical files.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSeedData } from "./build";

function repoRoot(): string {
  const root = process.cwd();
  const packageFile = path.join(root, "package.json");
  if (!existsSync(packageFile) || JSON.parse(readFileSync(packageFile, "utf8")).name !== "bill-bouncer") {
    throw new Error(`Run the seed generator from the bill-bouncer repo root (cwd is ${root}).`);
  }
  return root;
}

async function writeSeedFiles(): Promise<void> {
  const root = repoRoot();
  const output = await buildSeedData();
  for (const file of output.files) {
    const target = path.join(root, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.contents);
  }
  const bytes = (prefix: string) =>
    output.files.filter((f) => f.path.startsWith(prefix)).reduce((sum, f) => sum + (typeof f.contents === "string" ? Buffer.byteLength(f.contents) : f.contents.length), 0);
  console.log(`Wrote ${output.files.length} files.`);
  for (const line of output.summary) console.log(`  ${line}`);
  console.log(`  sizes: src/data ${(bytes("src/data") / 1024).toFixed(0)} KB, public/bills ${(bytes("public/bills") / 1024).toFixed(0)} KB, evals/data ${(bytes("evals/data") / 1024).toFixed(0)} KB`);
}

// An unhandled rejection exits non-zero with the error printed, which is what a failed seed run should do.
void writeSeedFiles();
