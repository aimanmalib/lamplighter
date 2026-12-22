// A crew stand-in for test/drill.test.ts: claims the night's lock with the bundled crew-lock module, says "ready" and
// sleeps until it is killed.
// Usage: node lock-child.mjs <bundled crew-lock file> <night folder>
import { pathToFileURL } from 'node:url';

const [lockFile, dir] = process.argv.slice(2);
if (lockFile === undefined || dir === undefined) {
  process.stderr.write('usage: lock-child.mjs <crew-lock file> <night folder>\n');
  process.exit(2);
}
const { claimCrew } = await import(pathToFileURL(lockFile).href);
claimCrew(dir);
process.stdout.write('ready\n');
setInterval(() => {}, 60_000);
