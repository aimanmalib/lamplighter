# 0013. The morning report opens with the night, drawn as a street

- Status: accepted
- Date: 2026-12-22

## Context

The report was correct but looked like any generated page: a cream background, a system font and ten sections of equal weight. A reader could not see the shape of the night (when work was finished, where it stopped, when the plug was pulled) without reading five tables.

## Decision

1. **One picture, made of facts.** The head of the report is a street at night with one lamp for each issue: lit for merged, dark for skipped, a flag for "Needs you", and a break in the ground line where the plug was pulled. `src/street.ts` computes it from the same facts as the tables.
2. **Hours, not a time scale.** Each stretch of street is one local clock hour and the lamps stand in the order they were finished. The stretches wrap like text, so a night of seventy issues can be read at 320 px without scrolling sideways. An hour in which nothing finished stays, dark.
3. **One lamp for each issue.** A merged issue that SonarQube still lists shows its flag, not a lit lamp. The tables list it twice, as ADR 0011 says.
4. **Shape before colour.** The four marks differ in shape, and each has a text label with its time for screen readers.
5. **Markdown shows the same marks** as characters in a text block, because GitHub shows the Markdown file. A test compares the two.
6. **Still one file.** No script, no font file, no image request, no animation. The head is night in light and in dark mode; the rest follows the reader's system.

## Consequences

- Distances between lamps do not mean time. The caption says so by naming order and hours.
- Over 24 hours only the hours that hold marks are shown.
- Rollback: `git revert` of the commit that added `src/street.ts`. No journal or configuration format changed.
