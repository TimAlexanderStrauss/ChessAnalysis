import chess
import chess.pgn
import pytest

from pipeline import analysis, chesscom, lichess, motifs, update

PGN = """[Event "Live Chess"]
[ECO "C20"]
[Result "0-1"]

1. f3 {[%clk 0:04:58]} e5 {[%clk 0:04:59]} 2. g4 {[%clk 0:00:20]} Qh4# {[%clk 0:04:50]} 0-1
"""


def raw_game(**changes):
    return {
        "url": "https://www.chess.com/game/live/42", "pgn": PGN, "rules": "chess",
        "time_class": "blitz", "time_control": "300", "rated": True, "end_time": 1700000000,
        "eco": "https://www.chess.com/openings/Kings-Pawn-Opening-Barnes-Opening-1...e5-2.g4",
        "white": {"username": "Me", "rating": 900, "result": "checkmated"},
        "black": {"username": "Other", "rating": 950, "result": "win"},
        **changes,
    }


def test_summary():
    entry = chesscom.summarize(raw_game(), "me")
    assert entry["id"] == "live-42"
    assert (entry["result"], entry["reason"], entry["color"]) == ("L", "checkmated", "w")
    assert entry["family"] == "Kings Pawn Opening"
    assert entry["plies"] == 4


def test_only_standard_games_with_a_result_count():
    assert chesscom.is_supported(raw_game())
    assert not chesscom.is_supported(raw_game(rules="chess960"))
    aborted = {"username": "Me", "rating": 900, "result": "aborted"}
    assert not chesscom.is_supported(raw_game(white=aborted, black=aborted))


@pytest.mark.parametrize("url, name", [
    ("https://www.chess.com/openings/Sicilian-Defense-Bowdler-Attack-2...e6-3.Nc3", "Sicilian Defense Bowdler Attack"),
    ("https://www.chess.com/openings/Italian-Game", "Italian Game"),
    (None, None),
])
def test_opening_name(url, name):
    assert chesscom.opening_name(url) == name


@pytest.mark.parametrize("mine, theirs, expected", [
    ("win", "resigned", ("W", "resigned")),
    ("timeout", "win", ("L", "timeout")),
    ("timevsinsufficient", "timevsinsufficient", ("D", "timevsinsufficient")),
])
def test_outcome(mine, theirs, expected):
    raw = {"white": {"result": mine}, "black": {"result": theirs}}
    assert chesscom.outcome(raw, "white") == expected


@pytest.mark.parametrize("value, expected", [("300", (300, 0)), ("180+2", (180, 2)), ("1/86400", (None, 0))])
def test_time_control(value, expected):
    assert chesscom.parse_time_control(value) == expected


def test_win_percent():
    assert analysis.win_percent(0) == 50
    assert analysis.win_percent(300) + analysis.win_percent(-300) == pytest.approx(100)
    assert analysis.win_percent(99999) == analysis.win_percent(1000)


def test_perfect_game_has_full_accuracy():
    assert analysis.game_accuracy([50.0] * 41) == pytest.approx((100, 100))


def test_accuracy_blames_the_right_side():
    wins = [50.0] * 11 + [20.0] * 30  # ply 10 is a white move
    white, black = analysis.game_accuracy(wins)
    assert white < 90
    assert black == pytest.approx(100)


def analyse(moves, evals, best, color="white", alternatives=None, clock=None):
    """build_analysis on hand-made engine output; missing best moves mean 'as played'."""
    board, pgn = chess.Board(), chess.pgn.Game()
    node = pgn
    for ply, san in enumerate(moves.split()):
        node = node.add_variation(board.parse_san(san))
        if clock:
            node.set_clock(clock[ply])
        board.push(node.move)
    played = [move.uci() for move in pgn.mainline_moves()] + [None]
    best = [best.get(ply, move) for ply, move in enumerate(played)]
    lines = [[chess.Move.from_uci(m)] if m else [] for m in best]
    summary = {"id": "x", "tc": "300", "color": color[0]}
    return analysis.build_analysis(pgn, summary, evals, best, lines, alternatives or {})


def count(side, grade):
    return side["grades"][analysis.GRADES.index(grade)]


def test_metrics_for_fools_mate():
    metrics, detail = analyse(
        "f3 e5 g4 Qh4#", [20, -80, -60, "#-1", "#-0"], {0: "e2e4", 2: "d2d4"},
        clock=[298, 299, 20, 290])
    assert count(metrics["me"], "x") == 1
    assert count(metrics["opp"], "x") == 0
    assert metrics["notes"][0][:5] == [2, "x", metrics["notes"][0][2], "g4", "d4"]
    # The clock before the move counts: 298 seconds left, not the 20 afterwards.
    assert metrics["me"]["clock"][0] == [2, 1]
    assert metrics["me"]["time"]["o"] == [2, 280.0]
    assert metrics["opp"]["tactics"]["mate"] == [1, 0]
    assert detail["san"] == ["f3", "e5", "g4", "Qh4#"]
    assert detail["wins"][-1] < 5


def test_missed_mate_and_hung_queen():
    # Scholar's mate is on, but white leaves the queen to the knight instead.
    metrics, _ = analyse(
        "e4 e5 Bc4 Nc6 Qh5 Nf6 Qg6", [20, 20, 20, 20, 20, 20, "#1", -900],
        {5: "g7g6", 6: "h5f7", 7: "h7g6"})
    assert metrics["me"]["tactics"]["mate"] == [0, 1]
    assert metrics["me"]["hung"] == {"Q": 1}
    assert metrics["me"]["missed"] == 1
    assert metrics["notes"][-1][5] == ["mate", "hung", "chance"]


def test_mate_is_one_chance_until_it_is_lost():
    player = analysis.Side(True)
    evals = ["#3", "#3", "#2", "#2", "#1", "#0"]
    board, move = chess.Board(), chess.Move.from_uci("e2e4")
    for ply in (0, 2, 4):
        analysis.count_tactics(player, board, move, [move], ply, 0, evals)
    assert player.tactics["mate"] == [1, 0]


def test_castling_book_and_great_move():
    metrics, detail = analyse(
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6", [20] * 9, {}, alternatives={7: 400}, color="black")
    assert metrics["opp"]["castled"] == ["k", 4]
    assert metrics["me"]["castled"] is None
    assert detail["grades"].startswith("kkkkkk")
    assert analysis.special_grade(chess.Board(), chess.Move.from_uci("e2e4"), 7, 50, {7: 400}) == "G"
    assert analysis.special_grade(chess.Board(), chess.Move.from_uci("e2e4"), 7, 50, {7: 30}) is None


FORK = "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1"
PIN = "4k3/8/2n5/8/8/8/4B3/4K3 w - - 0 1"


@pytest.mark.parametrize("rule, fen, san, expected", [
    (motifs.is_fork, FORK, "Nc7+", True),
    (motifs.is_fork, FORK, "Nb6", False),
    (motifs.is_pin, PIN, "Bb5", True),
    (motifs.is_pin, PIN, "Bd3", False),
    (motifs.is_sacrifice, "r1bq1rk1/ppp1nppp/3b4/3pp3/8/3BPN2/PPP2PPP/RNBQ1RK1 w - - 0 9", "Bxh7+", True),
    (motifs.is_sacrifice, "6k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1", "Qd7", False),
    # The knight on c3 already hangs: a quiet move elsewhere does not sacrifice it.
    (motifs.is_sacrifice, "4k3/8/8/8/1b6/2N5/7P/4K3 w - - 0 1", "h3", False),
    (motifs.is_sacrifice, "4k3/8/8/8/1b6/8/7P/1N2K3 w - - 0 1", "Nc3", True),
    (motifs.hung_piece, "4k3/8/8/3q4/8/4N3/8/4K3 w - - 0 1", "Nxd5", chess.QUEEN),
    (motifs.hung_piece, "4k3/8/2p5/3n4/8/4N3/8/4K3 w - - 0 1", "Nxd5", None),
])
def test_motifs(rule, fen, san, expected):
    board = chess.Board(fen)
    assert rule(board, board.parse_san(san)) == expected


def test_fork_counts_only_if_it_wins_material():
    board = chess.Board(FORK)
    fork, quiet = board.parse_san("Nc7+"), board.parse_san("Kd1")
    line = [chess.Move.from_uci(m) for m in ("d5c7", "e8d7", "c7a8")]
    for played, line_, loss, expected in (
        (fork, line, 0, [1, 0]), (quiet, line, 40, [0, 1]), (fork, line[:1], 0, [0, 0]), (quiet, line, 5, [0, 0]),
    ):
        player = analysis.Side(True)
        analysis.count_tactics(player, board, played, line_, 0, loss, [300, 0])
        assert player.tactics["fork"] == expected


def test_final_positions():
    board = chess.Board()
    assert analysis.final_score(board) is None
    for san in ("f3", "e5", "g4", "Qh4#"):
        board.push_san(san)
    assert analysis.final_score(board) == "#-0"
    assert analysis.score_to_cp("#-0") < 0 < analysis.score_to_cp("#0")


def test_first_analysed_month():
    from datetime import datetime
    assert update.first_analysed_month(12, datetime(2026, 12, 30)) == "2026-01"
    assert update.first_analysed_month(1, datetime(2026, 1, 5)) == "2026-01"
    assert update.first_analysed_month(3, datetime(2026, 1, 5)) == "2025-11"
    assert update.first_analysed_month(None, datetime(2026, 1, 5)) == "0000-00"


def test_sync_is_incremental(tmp_path, monkeypatch):
    calls = []
    months = {"2026-01": [raw_game()], "2026-02": [raw_game(url="https://www.chess.com/game/live/43", rules="chess960")]}
    monkeypatch.setattr(chesscom, "list_months", lambda *_: sorted(months))
    monkeypatch.setattr(chesscom, "fetch_month", lambda _, month, __: calls.append(month) or months[month])

    assert update.sync(update.Store(tmp_path, "Me"), chesscom, "Me", None, "") == 1
    calls.clear()
    months["2026-02"].append(raw_game(url="https://www.chess.com/game/live/44"))
    store = update.Store(tmp_path, "Me")
    assert update.sync(store, chesscom, "Me", None, "") == 1
    assert store.meta["months"] == ["2026-01", "2026-02"]

    calls.clear()
    assert update.sync(update.Store(tmp_path, "Me"), chesscom, "Me", None, "") == 0
    assert calls == ["2026-02"]


def test_new_username_discards_old_data(tmp_path):
    store = update.Store(tmp_path, "Me")
    store.save_month("2026-01", [{"id": "x", "end": 1}])
    store.save_meta()
    assert update.Store(tmp_path, "ME").month("2026-01")
    assert update.Store(tmp_path, "Someone").month("2026-01") == []


def lichess_game(**changes):
    return {
        "id": "abcd1234", "rated": True, "variant": "standard", "speed": "bullet", "status": "outoftime",
        "createdAt": 1700000000000, "lastMoveAt": 1700000100000, "winner": "black",
        "players": {
            "white": {"user": {"name": "Other"}, "rating": 1500, "ratingDiff": -5},
            "black": {"user": {"name": "Me"}, "rating": 1490, "ratingDiff": 6},
        },
        "opening": {"eco": "B10", "name": "Caro-Kann Defense: Two Knights Attack", "ply": 3},
        "moves": "e4 c6 Nc3 d5", "clocks": [6003, 6003, 5900, 5850],
        "clock": {"initial": 60, "increment": 0, "totalTime": 60}, **changes,
    }


def test_lichess_summary():
    entry = lichess.summarize(lichess_game(), "me")
    assert entry.keys() == chesscom.summarize(raw_game(), "me").keys()
    assert (entry["result"], entry["reason"], entry["color"]) == ("W", "timeout", "b")
    assert (entry["rating"], entry["oppRating"], entry["tc"]) == (1496, 1495, "60")
    assert entry["family"] == "Caro Kann Defense"
    assert [node.clock() for node in lichess.read_pgn(lichess_game()).mainline()][-1] == 58.5


@pytest.mark.parametrize("name, family", [
    ("Queen's Pawn Game: London System", "Queens Pawn Opening"),
    ("Van't Kruijs Opening", "Van t Kruijs Opening"),
    ("Gr\u00fcnfeld Defense: Exchange Variation", "Grunfeld Defense"),
    ("King's Indian Attack", "Kings Indian Attack"),
])
def test_lichess_openings_are_spelled_like_chesscom(name, family):
    assert lichess.summarize(lichess_game(opening={"eco": "A00", "name": name}), "Me")["family"] == family


def test_lichess_only_finished_standard_games_between_people():
    assert lichess.is_supported(lichess_game())
    assert not lichess.is_supported(lichess_game(variant="chess960"))
    assert not lichess.is_supported(lichess_game(status="aborted"))
    assert not lichess.is_supported(lichess_game(players={"white": {"aiLevel": 3}, "black": {}}))


def test_lichess_draws():
    shuffle = "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8"
    draw = lichess_game(status="draw", winner=None, moves=shuffle)
    assert lichess.summarize(draw, "Me")["reason"] == "repetition"
    assert lichess.summarize({**draw, "moves": "e4 e5"}, "Me")["reason"] == "agreed"
    assert lichess.summarize({**draw, "status": "outoftime"}, "Me")["reason"] == "timevsinsufficient"


def test_lichess_asks_only_for_recent_games(monkeypatch):
    asked = []
    monkeypatch.setattr(lichess, "request_games", lambda *_, **limits: asked.append(limits) or [lichess_game()])
    assert [month for month, _ in lichess.new_months("Me", None, [])] == ["2023-11"]
    list(lichess.new_months("Me", None, ["2023-01", "2023-11"]))
    assert asked == [{}, {"since": lichess.month_start("2023-09")}]


def test_one_site_failing_does_not_stop_the_other(tmp_path, monkeypatch):
    config = tmp_path / "config.json"
    config.write_text('{"username": "Me", "lichess_username": "Me", "analyze_months": 1, "nodes_per_position": 1}')

    def down(*_):
        raise update.FetchError("down")
        yield

    monkeypatch.setattr(chesscom, "new_months", down)
    monkeypatch.setattr(lichess, "new_months", lambda *_: [("2023-11", [lichess_game()])])
    monkeypatch.setattr("sys.argv", ["update", "--config", str(config), "--data", str(tmp_path / "data")])
    update.main()
    assert len(update.Store(tmp_path / "data" / "lichess", "Me").month("2023-11")) == 1


def test_slow_games_are_analysed_first_and_at_any_age(tmp_path, monkeypatch):
    config = tmp_path / "config.json"
    config.write_text('{"username": "Me", "analyze_months": 1, "analyze_always": ["daily"], "nodes_per_position": 1}')
    now = update.datetime.now(update.timezone.utc).strftime("%Y-%m")
    game = lambda number, kind: raw_game(url=f"https://www.chess.com/game/live/{number}", time_class=kind)
    months = {"2020-01": [game(1, "daily"), game(2, "bullet")], now: [game(3, "bullet"), game(4, "daily")]}
    order = []

    class Engine:
        configure = quit = lambda *_: None

    def evaluate(_, moves, __):
        return moves

    def build(_, entry, *__):
        order.append(entry["id"])
        return {"done": True}, {"id": entry["id"]}

    monkeypatch.setattr(chesscom, "new_months", lambda *_: months.items())
    monkeypatch.setattr(chesscom, "fetch_month", lambda _, month, __: months[month])
    monkeypatch.setattr(update.chess.engine.SimpleEngine, "popen_uci", lambda *_, **__: Engine())
    monkeypatch.setattr(analysis, "evaluate_positions", evaluate)
    monkeypatch.setattr(analysis, "build_analysis", build)
    monkeypatch.setattr("sys.argv", ["update", "--workers", "1", "--config", str(config), "--data", str(tmp_path / "data")])
    update.main()
    assert order == ["live-4", "live-1", "live-3"]
