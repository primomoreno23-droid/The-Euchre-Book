"""
Builds data/daily.json, the answer schedule for The Daily Euchster game
(daily.html / js/daily.js). Runs automatically at the end of build_data.py,
or on its own:

    python scripts/build_daily.py

How the schedule works:
  * Day 0 is the "start" date stored in the file (puzzle #1). Each later day
    is the next entry in "answers".
  * Every answer up to and including tomorrow is frozen, so re-running this
    never changes a puzzle someone may already be playing.
  * Everything after that is regenerated each run, MIN_DAYS_AHEAD days out.
    Answers are dealt in shuffled passes: every player in the pool comes up
    once before anyone repeats, and players who newly qualify join the
    current pass on the next run.
  * The pool is everyone with at least MIN_GAMES regular (non-tournament)
    games. Keep MIN_GAMES in sync with POOL_MIN_GAMES in js/daily.js.
  * Names are base64-encoded so the answers aren't readable at a glance.
"""
import base64
import json
import os
import random
from collections import Counter
from datetime import date, timedelta

GAMES = "data/games.json"
OUT = "data/daily.json"
MIN_GAMES = 5
MIN_DAYS_AHEAD = 60


def encode(name):
    return base64.b64encode(name.encode("utf-8")).decode("ascii")


def decode(s):
    return base64.b64decode(s).decode("utf-8")


def answer_pool(games):
    counts = Counter()
    for g in games:
        if g.get("tournament"):
            continue
        for p in g["pair1"] + g["pair2"]:
            counts[p] += 1
    return sorted(p for p, n in counts.items() if n >= MIN_GAMES)


def main():
    with open(GAMES, encoding="utf-8") as f:
        pool = answer_pool(json.load(f))
    pool_set = set(pool)

    today = date.today()
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            data = json.load(f)
        start = date.fromisoformat(data["start"])
        answers = [decode(a) for a in data["answers"]]
    else:
        start, answers = today, []

    # freeze everything through tomorrow (covers anyone a timezone ahead)
    today_idx = (today - start).days
    answers = answers[: max(today_idx + 2, 0)]

    # work out which players the current pass has already used
    used = set()
    for a in answers:
        if a in used or pool_set <= used:
            used = set()
        used.add(a)

    while len(answers) < today_idx + 1 + MIN_DAYS_AHEAD:
        remaining = [p for p in pool if p not in used]
        if not remaining:
            used, remaining = set(), list(pool)
        random.shuffle(remaining)
        # no back-to-back repeat across a pass boundary
        if answers and len(remaining) > 1 and remaining[0] == answers[-1]:
            remaining[0], remaining[1] = remaining[1], remaining[0]
        for p in remaining:
            answers.append(p)
            used.add(p)

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"start": start.isoformat(), "answers": [encode(a) for a in answers]}, f, indent=1)
    last = start + timedelta(days=len(answers) - 1)
    print(f"Wrote {OUT}: pool of {len(pool)} players, puzzles scheduled through {last.isoformat()}")


if __name__ == "__main__":
    main()
