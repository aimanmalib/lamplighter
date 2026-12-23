# Demo film

Watch it: <https://youtu.be/_lZCYVLsEK8> (145 seconds, English captions).

Sources of the film. The rendered files, the voice and the fonts stay out of the repository.

- [`skrip.json`](skrip.json): the narration, as captioned (`sari`) and as read aloud (`baca`).
- [`filem.json`](filem.json): scene times, captions, lamps and highlighted lines.
- [`scenes.tmpl`](scenes.tmpl): the scenes. [`make-template.py`](make-template.py) fills them from `filem.json` and `capture/`.
- [`issue-steps.py`](issue-steps.py): prints the six steps of one issue from the journal of a night.
- [`capture/`](capture): terminal text as it was printed, nothing retyped.

| On screen | Comes from |
| --- | --- |
| The report picture, first scene and Morning report | A screenshot of [`MORNING-REPORT.html`](../runs/2026-12-22-night-1/rendered/MORNING-REPORT.html), 1120 pixels wide. The yellow marks are added in the film |
| Tirion building the project | The recording of brief 003 (`sess_fee4687543623f8f`), minutes 4 to 10.6, sped up 33 times. The session's own summary: 12m 08s, 43 tool calls, $2.57. It ended at an approval prompt, see the [build ledger](../docs/BUILD-LEDGER.md) |
| `npm run ledger` | [`capture/ledger.txt`](capture/ledger.txt): the start and the last two lines of the output; `...` marks what is left out |
| Agents at work, six steps | [`capture/night-1-issue-22.txt`](capture/night-1-issue-22.txt): made by `issue-steps.py` from [`run.jsonl`](../runs/2026-12-22-night-1/run.jsonl), pull request 22 |
| Agents at work, the change | [`capture/pr-22.patch.txt`](capture/pr-22.patch.txt): parts of [`pr-22.patch`](../runs/2026-12-22-night-1/patches/pr-22.patch); `...` marks what is left out |
| Run log at 20:10 | [`capture/night-1-plug.txt`](capture/night-1-plug.txt): seven lines of the run log of `night-1`, in order |
| `npm run plug -- --step 5` | [`capture/plug.txt`](capture/plug.txt): one take on 22 December 2026, without the colour codes |
| The check of the night | [`capture/verify.txt`](capture/verify.txt): lines of [`VERIFY.txt`](../runs/2026-12-22-night-1/VERIFY.txt) in order; `...` marks what is left out |
| The narration | ElevenLabs (eleven_v3) read the `baca` text of [`skrip.json`](skrip.json) |
