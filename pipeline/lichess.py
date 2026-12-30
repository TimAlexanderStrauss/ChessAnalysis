"""Access to the public Lichess API; same interface as the chesscom module."""
import json
import unicodedata
from datetime import datetime, timezone
from urllib.parse import quote, urlencode

import chess.pgn

from .chesscom import opening_family
from .web import fetch

API_BASE = "https://lichess.org/api"

# Lichess status -> reason names of Chess.com, which the site displays.
REASONS = {
    "mate": "checkmated", "resign": "resigned", "outoftime": "timeout", "timeout": "abandoned",
    "stalemate": "stalemate", "insufficientMaterialClaim": "insufficient",
}
UNFINISHED = {"created", "started", "aborted", "noStart"}
CLASSES = {"ultraBullet": "ultra", "correspondence": "daily"}
# Both sites name these openings differently; one name keeps them in one group.
FAMILIES = {
    "Queens Pawn Game": "Queens Pawn Opening", "Kings Pawn Game": "Kings Pawn Opening",
    "Horwitz Defense": "Queens Pawn Opening", "Indian Defense": "Indian Game",
    "Nimzo Larsen Attack": "Nimzowitsch Larsen Attack", "Zukertort Opening": "Reti Opening",
    "Hungarian Opening": "Kings Fianchetto Opening", "Alekhine Defense": "Alekhines Defense",
    "Bird Opening": "Birds Opening", "Ruy Lopez": "Ruy Lopez Opening",
}
LOOKBACK_MONTHS = 2  # correspondence games can end long after the month they started in


def month_start(month):
    """'YYYY-MM' -> milliseconds since the epoch."""
    year, number = map(int, month.split("-"))
    return int(datetime(year, number, 1, tzinfo=timezone.utc).timestamp() * 1000)


def shift_month(month, offset):
    year, number = map(int, month.split("-"))
    index = year * 12 + number - 1 + offset
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def request_games(username, base, **limits):
    query = urlencode({"clocks": "true", "opening": "true", "perfType":
                       "ultraBullet,bullet,blitz,rapid,classical,correspondence", **limits})
    text = fetch(f"{base}/games/user/{quote(username)}?{query}", accept="application/x-ndjson")
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def new_months(username, since, known, base=API_BASE):
    """Yield (month, games) for everything that may be new. Games count for the month they began."""
    start = shift_month(known[-1], -LOOKBACK_MONTHS) if known else since
    limits = {"since": month_start(max(start, since or start))} if start else {}
    months = {}
    for raw in request_games(username, base, **limits):
        month = datetime.fromtimestamp(raw["createdAt"] / 1000, timezone.utc).strftime("%Y-%m")
        months.setdefault(month, []).append(raw)
    yield from sorted(months.items())


def fetch_month(username, month, base=API_BASE):
    return request_games(username, base, since=month_start(month), until=month_start(shift_month(month, 1)) - 1)


def is_supported(raw):
    """Finished standard games between people."""
    return (raw["variant"] == "standard" and raw["status"] not in UNFINISHED and bool(raw.get("moves"))
            and not any("aiLevel" in player for player in raw["players"].values()))


def game_id(raw):
    return f"lichess-{raw['id']}"


def read_pgn(raw):
    game = chess.pgn.Game()
    board, node = chess.Board(), game
    clocks = raw.get("clocks") or []
    for ply, san in enumerate(raw["moves"].split()):
        move = board.push_san(san)
        node = node.add_variation(move)
        if ply < len(clocks):
            node.set_clock(clocks[ply] / 100)
    return game


def plain_name(name):
    """Spell an opening like Chess.com does: "Queen's Gambit" -> "Queens Gambit"."""
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    for old, new in (("'s", "s"), ("'", " "), ("-", " "), (":", ""), (",", "")):
        name = name.replace(old, new)
    return " ".join(name.split())


def time_control(raw):
    if clock := raw.get("clock"):
        return f"{clock['initial']}+{clock['increment']}" if clock["increment"] else str(clock["initial"])
    return f"1/{raw.get('daysPerTurn', 0) * 86400}"


def draw_reason(raw, pgn):
    if raw["status"] == "outoftime":
        return "timevsinsufficient"
    if raw["status"] != "draw":
        return REASONS.get(raw["status"], raw["status"])
    board = pgn.end().board()
    if board.is_repetition(3):
        return "repetition"
    if board.is_fifty_moves():
        return "50move"
    return "insufficient" if board.is_insufficient_material() else "agreed"


def summarize(raw, username):
    players = raw["players"]
    names = {color: players[color].get("user", {}).get("name", "Anonym") for color in ("white", "black")}
    color = next((c for c in names if names[c].lower() == username.lower()), None)
    if color is None:
        raise ValueError(f"{username} spielt nicht in {raw['id']}")
    other = "black" if color == "white" else "white"
    winner = raw.get("winner")
    opening = (raw.get("opening") or {}).get("name")
    family = opening_family(plain_name(opening.split(":")[0])) if opening else None
    eco = (raw.get("opening") or {}).get("eco")
    pgn = read_pgn(raw)
    return {
        "id": game_id(raw),
        "url": f"https://lichess.org/{raw['id']}/{color}",
        "end": raw["lastMoveAt"] // 1000,
        "class": CLASSES.get(raw["speed"], raw["speed"]),
        "tc": time_control(raw),
        "rated": raw["rated"],
        "color": color[0],
        "rating": players[color].get("rating", 0) + players[color].get("ratingDiff", 0),
        "opp": names[other],
        "oppRating": players[other].get("rating", 0) + players[other].get("ratingDiff", 0),
        "result": "D" if winner is None else "W" if winner == color else "L",
        "reason": draw_reason(raw, pgn) if winner is None else REASONS.get(raw["status"], raw["status"]),
        "eco": eco,
        "opening": plain_name(opening) if opening else None,
        "family": "Old Benoni Defense" if eco == "A43" else FAMILIES.get(family, family),
        "plies": len(raw["moves"].split()),
        "chesscomAcc": None,
        "a": None,
    }
