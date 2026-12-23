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
SCALE = 1.5  # the report page is 1120 wide, the frame on screen 1680
TERMINALS = {
    "nightlog": "night-1-plug.txt",
    "plug": "plug.txt",
    "ledger": "ledger.txt",
    "issue": "night-1-issue-22.txt",
    "diff": "pr-22.patch.txt",
    "merge": "night-1-issue-22.txt",
    "verify": "verify.txt",
}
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


def coloured(name, file, wanted):
    """A captured patch: removed and added lines get the colour of their sign."""
    spans, calls = terminal(name, file, wanted)
    return re.sub(r'class="ln"( id="[^"]+">)([+-])', lambda m: f'class="ln {"new" if m[2] == "+" else "old"}"{m[1]}{m[2]}', spans), calls


def camera(name, views):
    """Moves over the report picture: x and y are the page pixels at the top left corner of the frame."""
    calls = []
    for view in views:
        to = f'x: {-view["x"] * SCALE * view["zoom"]:.1f}, y: {-view["y"] * SCALE * view["zoom"]:.1f}, scale: {view["zoom"]}'
        if "lama" in view:
            calls.append(f'tl.to("#cam-{name}", {{ {to}, duration: {view["lama"]}, ease: "power3.inOut" }}, {view["at"]});')
        else:
            calls.append(f'tl.set("#cam-{name}", {{ {to} }}, {view["at"]});')
    return calls


def marker(name, boxes):
    """Highlights on the report picture, in page pixels, wiped in from the left."""
    spans, calls = [], []
    for n, box in enumerate(boxes):
        x, y, w, h = (value * SCALE for value in box["kotak"])
        spans.append(f'<div class="mark" id="mark-{name}-{n}" style="left:{x:g}px;top:{y:g}px;width:{w:g}px;height:{h:g}px"></div>')
        calls.append(f'tl.fromTo("#mark-{name}-{n}", {{ scaleX: 0 }}, {{ scaleX: 1, duration: 0.45, ease: "power3.out" }}, {box["at"]});')
    return "".join(spans), calls


def main():
    film = json.loads((HERE / "filem.json").read_text(encoding="utf-8"))
    out = (HERE / "scenes.tmpl").read_text(encoding="utf-8")
    scenes = list(film["babak"].items())
    marks = {}
    for (name, at), (_, end) in zip(scenes, scenes[1:] + [("", film["tempoh"])]):
        marks[name], marks[f"{name}_d"] = f"{at:g}", f"{end - at:.2f}"

    roles, lamps = [], []
    for n, lamp in enumerate(film["lampu"]):
        roles.append(
            f'<div class="role">{LAMP.format(n=n)}<h3>{html.escape(lamp["role"])}</h3>'
            f'<p class="by">{html.escape(lamp["by"])}</p><p>{html.escape(lamp["job"])}</p></div>'
        )
        lamps.append(f'tl.fromTo("#lit{n}, #glow{n}", {{ opacity: 0 }}, {{ opacity: (i) => (i ? 1 : 0.2), duration: 0.35, ease: "power2.out" }}, {lamp["at"]});')
    marks["ROLES"], marks["LAMPS"] = "".join(roles), "\n      ".join(lamps)

    calls = []
    for name, file in TERMINALS.items():
        fill = coloured if file.endswith(".patch.txt") else terminal
        marks[f"T_{name}"], more = fill(name, file, film["sorot"].get(name, []))
        calls += more
    for name in ("hook", "wrong"):
        marks[f"M_{name}"], more = marker(name, film["tanda"][name])
        calls += camera(name, film["kamera"][name]) + more
    marks["CALLS"] = "\n      ".join(calls)

    out = re.sub(r"@(\w+)@", lambda m: marks[m.group(1)], out)
    (HERE / "index.tmpl").write_text(out, encoding="utf-8")


if __name__ == "__main__":
    main()
