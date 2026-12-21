#!/usr/bin/env python3
"""Apply YEN's patch plan to the engine mirror, or change nothing.

patch-plan.json maps each patch to its target file (relative to the mirror),
the reason it exists, and its edits: payload name -> number of places. An edit
replaces the text of patches/<name>.old with the text of patches/<name>.new.

Every edit must be found exactly as often as the plan says, or already hold its
end state in every place. Anything else is a moved anchor or a half-patched
file. All such problems are listed together, and no file is written.

Usage: patch-plan.py <mirror> [patch ...]   (default: the whole plan)
"""

import json
from pathlib import Path
import sys

PREP_DIR = Path(__file__).resolve().parent


class PlanError(Exception):
    """A plan that cannot be run."""


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise PlanError(f"duplicate key: {key}")
        result[key] = value
    return result


def load_plan():
    text = (PREP_DIR / "patch-plan.json").read_text(encoding="utf-8")
    plan = json.loads(text, object_pairs_hook=unique_object)
    if not isinstance(plan, dict) or not plan:
        raise PlanError("the plan holds no patch")
    for name, entry in plan.items():
        if not isinstance(entry, dict) or set(entry) != {"target", "reason", "edits"}:
            raise PlanError(f"{name}: a patch has exactly target, reason and edits")
        if not all(isinstance(entry[k], str) and entry[k] for k in ("target", "reason")):
            raise PlanError(f"{name}: target and reason must be text")
        edits = entry["edits"]
        if not isinstance(edits, dict) or not edits:
            raise PlanError(f"{name}: no edits")
        for edit, places in edits.items():
            if type(places) is not int or places < 1:
                raise PlanError(f"{name}: {edit}: places must be a count above 0")
    return plan


def payload(edit):
    sides = []
    for side in ("old", "new"):
        path = PREP_DIR / "patches" / f"{edit}.{side}"
        text = path.read_text(encoding="utf-8").rstrip("\n")
        if not text:
            raise PlanError(f"empty payload: {path.name}")
        sides.append(text)
    if sides[0] == sides[1]:
        raise PlanError(f"{edit}: the old and new text are the same")
    return sides


def state(text, old, new, places):
    """'pending', 'applied', or why the text is neither."""
    olds, news = text.count(old), text.count(new)
    # One side can hold the other: an added line keeps its neighbors.
    if old in new:
        olds -= news * new.count(old)
    elif new in old:
        news -= olds * old.count(new)
    if (olds, news) == (places, 0):
        return "pending"
    if (olds, news) == (0, places):
        return "applied"
    return f"{olds} places hold the old text and {news} the new text, expected {places}"


def patch(text, name, entry):
    """The patched text, whether it changed, and the problems found."""
    where = f"{name}: {entry['target']}"
    problems, states = [], {}
    for edit, places in entry["edits"].items():
        old, new = payload(edit)
        states[edit] = state(text, old, new, places)
        if states[edit] == "pending":
            text = text.replace(old, new)
        elif states[edit] != "applied":
            problems.append(f"{where}: {edit}: {states[edit]}")
    if not problems and len(set(states.values())) > 1:
        problems.append(f"{where}: half patched: {states}")
    return text, "pending" in states.values(), problems


def run(mirror, names):
    plan = load_plan()
    unknown = [name for name in names if name not in plan]
    if unknown:
        raise PlanError(f"unknown patch: {', '.join(unknown)}")
    texts, changed, problems, report = {}, set(), [], []
    for name in names or plan:
        entry = plan[name]
        target = mirror / entry["target"]
        if target not in texts:
            if not target.is_file():
                problems.append(f"{name}: target missing: {entry['target']}")
                continue
            with open(target, encoding="utf-8", newline="") as handle:
                texts[target] = handle.read()
        texts[target], applied, found = patch(texts[target], name, entry)
        problems += found
        if applied:
            changed.add(target)
        report.append((name, applied))
    if problems:
        for problem in problems:
            print(f"  ERROR: {problem}", file=sys.stderr)
        print(
            f"  ERROR: {len(problems)} engine patch problem(s), so no file was patched."
            " Read upstream's change, then correct the plan or the payload.",
            file=sys.stderr,
        )
        return 1
    for target in changed:
        with open(target, "w", encoding="utf-8", newline="") as handle:
            handle.write(texts[target])
    for name, applied in report:
        print(f"    {'Applied' if applied else 'Already in place'}: {name}")
    count = sum(applied for _, applied in report)
    print(f"  Engine patches: {count} applied, {len(report) - count} already in place")
    return 0


def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        return run(Path(argv[0]), argv[1:])
    except (PlanError, OSError, ValueError) as error:
        print(f"  ERROR: engine patch plan: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
