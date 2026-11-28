// Token launch radar, entrypoint (radar-2): the sealed snapshot in, the ranked board out.
//
// The pipeline, in order:
//   1. resolve paths — --input <snapshot.json|directory> (default /input) and the output dir
//      (--output, else MAKEFUN_OUTPUT_DIR, else /output)
//   2. load and validate the snapshot (parseSnapshot in lib/model.ts)
//   3. score every protocol with the radar-2 model (buildRadar in lib/model.ts)
//   4. refuse a board the gate rejects (boardIssue in lib/model.ts)
//   5. write board.json and data.js, copy dashboard/ and screenshots/
//   6. write dossier.json last (buildDossier in vendor/makefun-board.ts), so the scorer can
//      rebuild it from /output and compare bytes
//
// The dashboard is static (no framework, no network): dashboard/index.html, dashboard/app.css and
// dashboard/app.js read /output/data.js, written here from the same board. The model lives in
// lib/model.ts and the dossier builder is vendored; this file only runs the pipeline and enforces
// the gate's shape. Change the model, the page or the plan; keep the gate's shape.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

/** The gate's own caps (reference/gate.json): the text cap shapes the bytes, the rest refuse. */
const DOSSIER_TEXT_MAX_BYTES = 65_536;
const DOSSIER_SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DOSSIER_DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const SCREENSHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SCREENSHOTS_REQUIRED = 3;

/** The repository's own directory, so dashboard/ and screenshots/ are found wherever the entry runs. */
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

/** --name <value> from the arguments, or the fallback. Accepts both --name value and --name=value. */
function cliArg(name: string, fallback: string): string {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const joined = process.argv.find((a) => a.startsWith(`${flag}=`));
  return joined === undefined ? fallback : joined.slice(flag.length + 1);
}

/** Stop the run with a message on stderr and the given exit code. */
function fail(message: string, code: number): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

/** Stage 1 — the snapshot's path: --input <snapshot.json|directory>, default /input. */
function snapshotPath(): string {
  const given = cliArg('input', '/input');
  return given.endsWith('.json') ? given : join(given, 'snapshot.json');
}

/** Stage 1 — the output directory: --output, else MAKEFUN_OUTPUT_DIR, else /output. */
function outputDir(): string {
  return cliArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
}

/** Stage 2 — read the snapshot file and parse it into the shape the model scores. */
function loadSnapshot(path: string): ReturnType<typeof parseSnapshot> {
  if (!existsSync(path)) {
    fail(`no snapshot at ${path}: pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
  }
  return parseSnapshot(readFileSync(path, 'utf8'));
}

/** Stages 3 and 4 — score the snapshot, and refuse a board the gate will not take. */
function scoreSnapshot(snapshot: ReturnType<typeof parseSnapshot>): ReturnType<typeof buildRadar> {
  const scored = buildRadar(snapshot);
  const issue = boardIssue(scored.board, snapshot);
  if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`, 1);
  return scored;
}

/** Copy one directory's regular files into `dest`, skipping names that start with a dot. Returns the names copied. */
function copyFiles(source: string, dest: string): string[] {
  if (!existsSync(source)) return [];
  mkdirSync(dest, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(source)) {
    if (name.startsWith('.')) continue;
    const file = join(source, name);
    if (!statSync(file).isFile()) continue;
    copyFileSync(file, join(dest, name));
    copied.push(name);
  }
  return copied;
}

/** Stage 5 — the screenshots: the gate wants 3 (board, detail, filtered) with plain names. */
function checkScreenshots(shots: string[]): void {
  if (shots.length < SCREENSHOTS_REQUIRED) {
    fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`, 1);
  }
  for (const name of shots) {
    if (!SCREENSHOT_NAME.test(name)) {
      fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`, 1);
    }
  }
}

/** Stages 5 and 6 — write the board, the data script and the copied assets, dossier last. Returns the screenshot names. */
function writeOutputs(out: string, scored: ReturnType<typeof buildRadar>): string[] {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: scored.board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(scored.radar));
  copyFiles(join(repoRoot, 'dashboard'), join(out, 'dashboard'));
  const shots = copyFiles(join(repoRoot, 'screenshots'), join(out, 'screenshots'));
  checkScreenshots(shots);
  // The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: DOSSIER_TEXT_MAX_BYTES,
      screenshots: DOSSIER_SCREENSHOT_CAPS,
      dashboard: DOSSIER_DASHBOARD_CAPS,
    }),
  );
  return shots;
}

/** The whole run, in pipeline order. */
function main(): void {
  const inputFile = snapshotPath();
  const out = outputDir();
  const snapshot = loadSnapshot(inputFile);
  const scored = scoreSnapshot(snapshot);
  const shots = writeOutputs(out, scored);
  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${scored.board.length} rows scored (${scored.radar.early_size} early, ${scored.radar.live_size} live set aside)\n` +
      `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (3 files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
  );
}

main();
