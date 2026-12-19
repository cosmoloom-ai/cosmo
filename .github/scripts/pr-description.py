"""Checks that a pull request's description fills in the template.

Reads the description from PR_BODY. Every section of
.github/pull_request_template.md must have text of its own (HTML comments
and the template's checkbox lines don't count), and "How it was tested" must
tick at least one system. Prints what is missing and exits 1 when anything
is.

    PR_BODY="$(cat body.md)" python3 .github/scripts/pr-description.py
"""

import os
import re
import sys

REQUIRED = ["What and why", "Linked issue", "How it was tested", "Screenshots", "Risk", "AI"]
SYSTEMS = ["macOS", "Windows", "Linux (X11)", "Linux (Wayland)"]
BOX = re.compile(r"^\s*[-*]\s*\[( |x|X)\]\s*(.*?)\s*$")


def sections(body: str) -> dict[str, str]:
    body = re.sub(r"<!--.*?-->", "", body, flags=re.S).replace("\r\n", "\n")
    found: dict[str, str] = {}
    name = None
    for line in body.split("\n"):
        heading = re.match(r"^##\s+(.+?)\s*#*\s*$", line)
        if heading:
            name = heading.group(1).strip()
            found.setdefault(name, "")
        elif name is not None:
            found[name] += line + "\n"
    return found


def problems(body: str) -> list[str]:
    found = {k.lower(): v for k, v in sections(body).items()}
    out = []
    for name in REQUIRED:
        text = found.get(name.lower())
        if text is None:
            out.append(f'"{name}" is missing: keep every section of the template.')
            continue
        lines = [l for l in text.split("\n") if l.strip()]
        boxes = [BOX.match(l) for l in lines]
        prose = [l for l, b in zip(lines, boxes) if not (b and b.group(2) in SYSTEMS)]
        if not prose:
            out.append(f'"{name}" is empty: fill it in, or write "N/A" and why.')
        if name == "How it was tested":
            ticked = [b.group(2) for b in boxes if b and b.group(1) in "xX" and b.group(2) in SYSTEMS]
            if not ticked:
                out.append('"How it was tested": tick the systems you really ran the change on.')
    return out


def main() -> int:
    missing = problems(os.environ.get("PR_BODY", ""))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not missing:
        print("The description fills in every section.")
        return 0
    for p in missing:
        print(f"::error title=Pull request description::{p}")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write("### Pull request description\n\nEdit the description (CONTRIBUTING.md, Pull requests):\n\n")
            f.writelines(f"- {p}\n" for p in missing)
    return 1


if __name__ == "__main__":
    sys.exit(main())
