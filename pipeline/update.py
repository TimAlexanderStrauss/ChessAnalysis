"""Fetch new games, analyse what is missing and write the data the site reads.

    python -m pipeline.update --engine stockfish --minutes 20
"""
import argparse
import json
import os
import shutil
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import chess.engine

from . import analysis, chesscom

ROOT = Path(__file__).resolve().parent.parent
MIN_PLIES = 4  # shorter games were aborted; there is nothing to analyse
SCHEMA = 1


def read_json(path, default=None):
    return json.loads(path.read_text("utf-8")) if path.exists() else default


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), "utf-8")
    temporary.replace(path)


class Store:
    """data/meta.json, data/index/<month>.json and data/games/<id>.json."""

    def __init__(self, root, username):
        self.root = root
        self.meta = read_json(root / "meta.json", {})
        changed = self.meta and (
            self.meta["username"].lower() != username.lower() or self.meta["schema"] != SCHEMA
        )
        if changed:
            print("Anderer Benutzername oder altes Datenformat: Daten werden neu aufgebaut.")
            shutil.rmtree(root / "index", ignore_errors=True)
            shutil.rmtree(root / "games", ignore_errors=True)
            self.meta = {}
        self.meta = {"schema": SCHEMA, "username": username, "months": self.meta.get("months", [])}

    def month(self, month):
        return read_json(self.root / "index" / f"{month}.json", [])

    def save_month(self, month, games):
        write_json(self.root / "index" / f"{month}.json", sorted(games, key=lambda g: g["end"]))
        if games and month not in self.meta["months"]:
            self.meta["months"] = sorted(self.meta["months"] + [month])

    def save_detail(self, detail):
        write_json(self.root / "games" / f"{detail['id']}.json", detail)

    def save_meta(self):
        write_json(self.root / "meta.json", self.meta)


def sync(store, username, since, base):
    """Add games that are not in the index yet. Returns the number added."""
    months = [m for m in chesscom.list_months(username, base) if not since or m >= since]
    known = store.meta["months"]
    # Finished months never change, so only the latest known one is read again.
    wanted = [m for m in months if m not in known or m >= known[-1]]
    added = 0
    for month in wanted:
        games = store.month(month)
        ids = {game["id"] for game in games}
        fresh = []
        for raw in chesscom.fetch_month(username, month, base):
            if not chesscom.is_supported(raw) or chesscom.game_id(raw) in ids:
                continue
            try:
                fresh.append(chesscom.summarize(raw, username))
            except ValueError as error:
                print(f"Übersprungen: {error}")
        if fresh:
            store.save_month(month, games + fresh)
            added += len(fresh)
    store.save_meta()
    return added


def first_analysed_month(count, now):
    if not count:
        return "0000-00"
    months = now.year * 12 + now.month - 1 - (count - 1)
    return f"{months // 12:04d}-{months % 12 + 1:02d}"


def pending(games):
    return [g for g in games if g["a"] is None and g["plies"] >= MIN_PLIES]


def analyse_month(store, username, month, engines, nodes, deadline, base):
    """Analyse open games of one month, newest first. Returns the number done."""
    index = store.month(month)
    todo = sorted(pending(index), key=lambda g: -g["end"])
    if not todo:
        return 0
    raws = {chesscom.game_id(r): r for r in chesscom.fetch_month(username, month, base)
            if chesscom.is_supported(r)}

    def work(entry):
        if time.monotonic() > deadline:
            return entry, None
        engine = engines.pop()
        try:
            pgn = chesscom.read_pgn(raws[entry["id"]])
            output = analysis.evaluate_positions(engine, list(pgn.mainline_moves()), nodes)
            return entry, analysis.build_analysis(pgn, entry, *output)
        finally:
            engines.append(engine)

    done = 0
    with ThreadPoolExecutor(len(engines)) as pool:
        for future in as_completed([pool.submit(work, entry) for entry in todo]):
            entry, result = future.result()
            if result:
                entry["a"], detail = result
                store.save_detail(detail)
                done += 1
    if done:
        store.save_month(month, index)
    return done


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", default="stockfish")
    parser.add_argument("--minutes", type=float, default=20, help="time budget for the engine")
    parser.add_argument("--workers", type=int, default=os.cpu_count() or 1)
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    parser.add_argument("--data", type=Path, default=ROOT / "data")
    parser.add_argument("--api", default=chesscom.API_BASE)
    args = parser.parse_args()

    config = read_json(args.config)
    username = config["username"].strip()
    if not username:
        print("::error::In config.json ist kein Chess.com-Benutzername eingetragen.")
        raise SystemExit(1)

    deadline = time.monotonic() + args.minutes * 60
    store = Store(args.data, username)
    added = sync(store, username, config.get("since"), args.api)
    print(f"{added} neue Partien")

    first = first_analysed_month(config.get("analyze_months"), datetime.now(timezone.utc))
    months = [m for m in reversed(store.meta["months"]) if m >= first]
    done = 0
    engines = []
    try:
        if any(pending(store.month(month)) for month in months):
            for _ in range(args.workers):
                engine = chess.engine.SimpleEngine.popen_uci(args.engine, timeout=60)
                engines.append(engine)
                engine.configure({"Threads": 1, "Hash": 64})
        for month in months:
            if time.monotonic() > deadline:
                break
            done += analyse_month(store, username, month, engines,
                                  config["nodes_per_position"], deadline, args.api)
    finally:
        for engine in engines:
            engine.quit()

    left = sum(len(pending(store.month(month))) for month in months)
    print(f"{done} Partien analysiert, {left} offen")
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as handle:
            # Continue only while there is progress, so a stuck game cannot loop forever.
            handle.write(f"continue={'true' if done and left else 'false'}\n")


if __name__ == "__main__":
    main()
