# Brief 005d — `stopStrays` misses Tirion itself

Found on 2026-12-22 with a real run: Tirion makes itself non-dumpable, so `/proc/<pid>/cwd` of a live `tirion` process cannot be read (even by the same user), and `stopStrays` in `src/strays.ts` skips it. Its command line stays readable: `tirion --prompt … --cd <workspace> …`. After a SIGKILL of the crew
that Tirion can keep editing while the next crew works in the same folder.

Read `src/strays.ts` and `test/strays.test.ts`. Same hard rules as brief 005 (strict SonarQube profile, no new dependency). Change only these two files. Write files ONLY with your file tools; in the shell run ONLY the two check commands at the end, one per call, no pipes or redirects, plus plain read-only `grep`, `sed -n`, `ls`, `cat`.

1. When the `cwd` link of a live process cannot be read, read `/proc/<pid>/cmdline` (arguments separated by NUL). The process is a stray when one argument AFTER the first is an absolute path equal to `dir` or below it (compare with both the given and the real path of `dir`; `--cd=<dir>` counts as well). When the `cwd` link CAN be read, only the
   `cwd` decides, as today: an editor or a shell elsewhere that merely names the folder is never killed. A path inside a longer text (a prompt that mentions the folder) does not count.
2. A process whose `cwd` cannot be read and that belongs to another user never matches (`fs.statSync('/proc/<pid>').uid` differs from `process.getuid()`); no error for it.
3. Tests with the fake `/proc` folder: hidden `cwd` with `--cd <dir>` is killed; `--cd=<dir>` is killed; a hidden process naming a sibling folder, or the folder only inside its prompt text, survives; a readable `cwd` elsewhere with `<dir>` as an argument survives; protected ancestors survive. A `cwd` that is missing from the fake process folder stands for "cannot be read".

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/strays.test.ts`, get both clean, then stop. Report the last lines and anything you could not follow.
