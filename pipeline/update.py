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

from . import analysis, chesscom, lichess
from .web import FetchError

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
    """meta.json, index/<month>.json and games/<id>.json of one player on one site."""

    def __init__(self, root, username):
        self.root = root
        self.meta = read_json(root / "meta.json", {})
        changed = self.meta and (
            self.meta["username"].lower() != username.lower() or self.meta["schema"] != SCHEMA
        )
        if changed:
            print(f"{username}: Anderer Benutzername oder altes Datenformat: Daten werden neu aufgebaut.")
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


def sync(store, site, username, since, base):
    """Add games that are not in the index yet. Returns the number added."""
    added = 0
    for month, raws in site.new_months(username, since, store.meta["months"][:], base):
        games = store.month(month)
        ids = {game["id"] for game in games}
        fresh = []
        for raw in raws:
            if not site.is_supported(raw) or site.game_id(raw) in ids:
                continue
            try:
                fresh.append(site.summarize(raw, username))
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


def pending(games, classes=None):
    """Games still to be analysed, optionally only those of the given time classes."""
    return [g for g in games if g["a"] is None and g["plies"] >= MIN_PLIES
            and (classes is None or g["class"] in classes)]


def analyse_month(store, site, username, month, classes, engines, nodes, deadline, base):
    """Analyse open games of one month, newest first. Returns the number done."""
    index = store.month(month)
    todo = sorted(pending(index, classes), key=lambda g: -g["end"])
    if not todo:
        return 0
    raws = {site.game_id(r): r for r in site.fetch_month(username, month, base) if site.is_supported(r)}

    def work(entry):
        if time.monotonic() > deadline:
            return entry, None
        engine = engines.pop()
        try:
            pgn = site.read_pgn(raws[entry["id"]])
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
    parser.add_argument("--chesscom-api", default=chesscom.API_BASE)
    parser.add_argument("--lichess-api", default=lichess.API_BASE)
    args = parser.parse_args()

    config = read_json(args.config)
    # Chess.com data stays at the top level, Lichess has its own folder of the same layout.
    accounts = [
        (chesscom, (config.get("username") or "").strip(), args.data, args.chesscom_api),
        (lichess, (config.get("lichess_username") or "").strip(), args.data / "lichess", args.lichess_api),
    ]
    accounts = [account for account in accounts if account[1]]
    if not accounts:
        print("::error::In config.json ist kein Benutzername eingetragen.")
        raise SystemExit(1)

    deadline = time.monotonic() + args.minutes * 60
    first = first_analysed_month(config.get("analyze_months"), datetime.now(timezone.utc))
    always = config.get("analyze_always") or []
    work, reached = [], 0
    for site, username, folder, base in accounts:
        try:
            store = Store(folder, username)
            print(f"{username}: {sync(store, site, username, config.get('since'), base)} neue Partien")
        except FetchError as error:
            # One site being down must not stop the other.
            print(f"::warning::{error}")
            continue
        reached += 1
        # Slow games are few and the most instructive: they come first, whatever their age.
        work += [(True, month, always, store, site, username, base) for month in store.meta["months"]]
        work += [(False, month, None, store, site, username, base) for month in store.meta["months"] if month >= first]
    if not reached:
        raise SystemExit(1)

    work.sort(key=lambda item: item[:2], reverse=True)
    done = 0
    engines = []
    try:
        if any(pending(store.month(month), classes) for _, month, classes, store, *_ in work):
            for _ in range(args.workers):
                engine = chess.engine.SimpleEngine.popen_uci(args.engine, timeout=60)
                engines.append(engine)
                engine.configure({"Threads": 1, "Hash": 64})
        for _, month, classes, store, site, username, base in work:
            if time.monotonic() > deadline:
                break
            try:
                done += analyse_month(store, site, username, month, classes, engines,
                                      config["nodes_per_position"], deadline, base)
            except FetchError as error:
                print(f"::warning::{error}")
    finally:
        for engine in engines:
            engine.quit()

    left = len({game["id"] for _, month, classes, store, *_ in work
                for game in pending(store.month(month), classes)})
    print(f"{done} Partien analysiert, {left} offen")
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as handle:
            # Continue only while there is progress, so a stuck game cannot loop forever.
            handle.write(f"continue={'true' if done and left else 'false'}\n")


if __name__ == "__main__":
    main()
