#!/usr/bin/env python3
"""Writes index.tmpl from scenes.tmpl, filem.json (times, lamps, highlighted lines) and the captured text in capture/.

The terminal text on screen is the captured text, letter for letter; a line that filem.json wants to highlight and that is
not in the capture stops the script.  Usage: python3 make-template.py
"""
import html
import json
import pathlib
import re

HERE = pathlib.Path(__file__).resolve().parent
LAMP = (
    '<svg viewBox="0 0 16 48" aria-hidden="true"><path id="glow{n}" class="glow" d="M5.5 13H10.5L15 48H1Z"/>'
    '<rect class="iron" x="7.25" y="13" width="1.5" height="35"/><rect class="iron" x="5" y="46.5" width="6" height="1.5"/>'
    '<path class="glass" d="M3.5 5.5H12.5L10.5 13H5.5Z"/><path id="lit{n}" class="lit" d="M4 6H12L10.2 12.5H5.8Z"/>'
    '<path class="iron" d="M5 5.5 8 2.5 11 5.5Z"/></svg>'
)


def terminal(name, file, wanted):
    """The captured lines as spans, and the timeline calls that highlight the wanted ones."""
    lines = (HERE / "capture" / file).read_text(encoding="utf-8").rstrip("\n").split("\n")
    calls = []
    for want in wanted:
        hits = [i for i, line in enumerate(lines) if want["cari"] in line]
        nth = want.get("ke", 1)
        if len(hits) < nth:
            raise SystemExit(f"{file}: no line {nth} with {want['cari']!r}")
        calls.append(f'tl.set("#{name}-{hits[nth - 1]}", {{ className: "ln hot" }}, {want["at"]});')
    spans = [f'<span class="ln" id="{name}-{i}">{html.escape(line) or " "}</span>' for i, line in enumerate(lines)]
    return "".join(spans), calls


def main():
    film = json.loads((HERE / "filem.json").read_text(encoding="utf-8"))
    out = (HERE / "scenes.tmpl").read_text(encoding="utf-8")
    start, end = film["babak"], film["tempoh"]
    marks = {name: f"{at:g}" for name, at in start.items()}
    marks["roles_d"] = f"{start['tirion'] - start['roles']:g}"
    marks["tirion_v"] = f"{start['ledger'] - start['tirion']:g}"
    marks["tirion_d"] = marks["tirion_v"]
    marks["ledger_d"] = f"{start['plug'] - start['ledger']:.2f}"
    marks["plug_d"] = f"{start['again'] - start['plug']:.2f}"
    marks["again_d"] = f"{end - start['again']:.2f}"

    roles, lamps = [], []
    for n, lamp in enumerate(film["lampu"]):
        roles.append(
            f'<div class="role">{LAMP.format(n=n)}<h3>{html.escape(lamp["role"])}</h3>'
            f'<p class="by">{html.escape(lamp["by"])}</p><p>{html.escape(lamp["job"])}</p></div>'
        )
        lamps.append(f'tl.fromTo("#lit{n}, #glow{n}", {{ opacity: 0 }}, {{ opacity: (i) => (i ? 1 : 0.2), duration: 0.35, ease: "power2.out" }}, {lamp["at"]});')
    marks["ROLES"], marks["LAMPS"] = "".join(roles), "\n      ".join(lamps)

    hots = []
    for mark, name, file in (("NIGHTLOG", "nightlog", "night-1-plug.txt"), ("PLUG", "plug", "plug.txt"), ("LEDGER", "ledger", "ledger.txt")):
        marks[mark], calls = terminal(name, file, film["sorot"].get(name, []))
        hots += calls
    marks["HOTS"] = "\n      ".join(hots)

    out = re.sub(r"@(\w+)@", lambda m: marks[m.group(1)], out)
    (HERE / "index.tmpl").write_text(out, encoding="utf-8")


if __name__ == "__main__":
    main()
