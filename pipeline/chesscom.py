"""Access to the public Chess.com API and conversion of its game records."""
import io
import json
import re
import time
import urllib.error
import urllib.request
from urllib.parse import quote

import chess.pgn

API_BASE = "https://api.chess.com/pub"
USER_AGENT = "schach-analyse/1.0 (GitHub Actions)"

DRAW_CODES = {
    "agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient",
}


class ChessComError(RuntimeError):
    pass


def fetch_json(url, attempts=4, pause=5.0):
    """GET a JSON document. Requests are made one at a time, as the API asks."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(1, attempts + 1):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code in (404, 410):
                raise ChessComError(f"Nicht gefunden: {url}") from error
            if error.code != 429 and error.code < 500 or attempt == attempts:
                raise ChessComError(f"HTTP {error.code} für {url}") from error
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
            if attempt == attempts:
                raise ChessComError(f"Keine Verbindung zu {url}: {error}") from error
        time.sleep(pause * attempt)


def list_months(username, base=API_BASE):
    """Months with games as 'YYYY-MM', oldest first."""
    data = fetch_json(f"{base}/player/{quote(username.lower())}/games/archives")
    return sorted("-".join(url.rstrip("/").split("/")[-2:]) for url in data["archives"])


def fetch_month(username, month, base=API_BASE):
    year, number = month.split("-")
    return fetch_json(f"{base}/player/{quote(username.lower())}/games/{year}/{number}")["games"]


def is_supported(raw):
    """Only standard chess with a result: variants and aborted games would distort the statistics."""
    return (raw.get("rules") == "chess" and bool(raw.get("pgn"))
            and "aborted" not in (raw["white"]["result"], raw["black"]["result"]))


def game_id(raw):
    kind, number = raw["url"].rstrip("/").split("/")[-2:]
    return f"{kind}-{number}"


def opening_name(eco_url):
    """'.../openings/Sicilian-Defense-Bowdler-Attack-2...e6' -> 'Sicilian Defense Bowdler Attack'."""
    if not eco_url:
        return None
    slug = eco_url.rstrip("/").split("/")[-1]
    slug = re.split(r"-?\d+\.", slug)[0].strip("-.")
    return slug.replace("-", " ") or None


def opening_family(name):
    """Group variations: everything up to the first word that ends an opening's name."""
    if not name:
        return None
    words = name.split()
    for index, word in enumerate(words):
        if word in ("Defense", "Opening", "Game", "Gambit", "Attack", "System", "Formation"):
            return " ".join(words[: index + 1])
    return name


def parse_time_control(value):
    """Base time and increment in seconds; (None, 0) for daily chess."""
    if not value or "/" in value:
        return None, 0
    base, _, increment = value.partition("+")
    return int(base), int(increment or 0)


def outcome(raw, color):
    """Result from the player's view and the reason the game ended."""
    other = "black" if color == "white" else "white"
    mine, theirs = raw[color]["result"], raw[other]["result"]
    if mine == "win":
        return "W", theirs
    if mine in DRAW_CODES:
        return "D", mine
    return "L", mine


def player_color(raw, username):
    if raw["white"]["username"].lower() == username.lower():
        return "white"
    if raw["black"]["username"].lower() == username.lower():
        return "black"
    raise ValueError(f"{username} spielt nicht in {raw['url']}")


def read_pgn(raw):
    game = chess.pgn.read_game(io.StringIO(raw["pgn"]))
    if game is None or game.errors:
        raise ValueError(f"PGN nicht lesbar: {raw['url']}")
    return game


def summarize(raw, username):
    """Index entry for one game: everything that needs no engine."""
    color = player_color(raw, username)
    other = "black" if color == "white" else "white"
    result, reason = outcome(raw, color)
    pgn = read_pgn(raw)
    opening = opening_name(raw.get("eco") or pgn.headers.get("ECOUrl"))
    theirs = (raw.get("accuracies") or {}).get(color)
    return {
        "id": game_id(raw),
        "url": raw["url"],
        "end": raw["end_time"],
        "class": raw["time_class"],
        "tc": raw["time_control"],
        "rated": bool(raw.get("rated")),
        "color": color[0],
        "rating": raw[color]["rating"],
        "opp": raw[other]["username"],
        "oppRating": raw[other]["rating"],
        "result": result,
        "reason": reason,
        "eco": pgn.headers.get("ECO"),
        "opening": opening,
        "family": opening_family(opening),
        "plies": sum(1 for _ in pgn.mainline_moves()),
        "chesscomAcc": round(theirs, 1) if theirs is not None else None,
        "a": None,
    }
