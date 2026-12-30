"""Engine analysis of a single game and the metrics derived from it.

Win probability, move accuracy and game accuracy follow the formulas Lichess
publishes (https://lichess.org/page/accuracy). They are therefore *not* the
same numbers as Chess.com's proprietary "accuracy". The limits between inaccuracy,
mistake and blunder are the ones Chess.com publishes.
"""
import math
import statistics
from collections import Counter

import chess
import chess.engine

from . import motifs
from .chesscom import parse_time_control

CP_CAP = 1000
MATE_SCORE = 100000
# Loss of win probability, in percentage points.
EXCELLENT, INACCURACY, MISTAKE, BLUNDER = 2, 5, 10, 20
ONLY_MOVE = 15  # a "great" move is at least this much better than every alternative
OPENING_PLIES = 20
ENDGAME_PIECES = 6
CLOCK_LIMITS = (0.5, 0.25, 0.1)  # share of the base time left before the move
AHEAD, BEHIND = 70, 30
SHORT_MATE = 3
MOVE_BUCKET, MOVE_BUCKETS = 5, 9  # moves 1-5, 6-10, ... 41 and later

# One letter per move in the detail file; the order is the order of the counts.
GRADES = "BGbegkfimx"
BRILLIANT, GREAT, BEST, FINE, GOOD, BOOK, FORCED, INACCURATE, WRONG, LOSING = GRADES


def win_percent(cp):
    """Win probability of the side the evaluation belongs to."""
    cp = max(-CP_CAP, min(CP_CAP, cp))
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(before, after):
    if after >= before:
        return 100.0
    raw = 103.1668100711649 * math.exp(-0.04354415386753951 * (before - after)) - 3.166924740191411
    return max(0.0, min(100.0, raw + 1))


def game_accuracy(white_wins):
    """(white, black) accuracy from the win probabilities of all positions, white's view."""
    count = len(white_wins)
    if count < 3:
        return None, None
    size = min(max(2, min(8, (count - 1) // 10)), count)
    windows = [white_wins[:size]] * (size - 2)
    windows += [white_wins[i:i + size] for i in range(count - size + 1)]
    weights = [max(0.5, min(12, statistics.pstdev(window))) for window in windows]
    sides = {0: [], 1: []}
    for ply in range(count - 1):
        before, after = white_wins[ply], white_wins[ply + 1]
        if ply % 2:
            before, after = 100 - before, 100 - after
        sides[ply % 2].append((move_accuracy(before, after), weights[ply]))
    result = []
    for moves in (sides[0], sides[1]):
        weighted = sum(a * w for a, w in moves) / sum(w for _, w in moves)
        harmonic = len(moves) / sum(1 / max(1, a) for a, _ in moves)
        result.append((weighted + harmonic) / 2)
    return tuple(result)


def phase(board, ply):
    pieces = chess.popcount(board.occupied & ~board.pawns & ~board.kings)
    if pieces <= ENDGAME_PIECES:
        return "e"
    return "o" if ply < OPENING_PLIES else "m"


def grade_by_loss(loss, is_best):
    if is_best:
        return BEST
    if loss < EXCELLENT:
        return FINE
    if loss < INACCURACY:
        return GOOD
    if loss < MISTAKE:
        return INACCURATE
    return WRONG if loss < BLUNDER else LOSING


def clock_bucket(share):
    for index, limit in enumerate(CLOCK_LIMITS):
        if share > limit:
            return index
    return len(CLOCK_LIMITS)


def format_score(score):
    """White's view: centipawns as int, forced mate as '#n' / '#-n'."""
    white = score.white()
    return f"#{white.mate()}" if white.is_mate() else white.score()


def score_to_cp(value):
    if isinstance(value, str):
        return -MATE_SCORE if value.startswith("#-") else MATE_SCORE
    return value


def final_score(board):
    """Evaluation of a finished position, or None if the game was not over on the board."""
    if board.is_checkmate():
        # No distance is left to count; '#0' alone would not say who won.
        return "#-0" if board.turn == chess.WHITE else "#0"
    if board.is_stalemate() or board.is_insufficient_material():
        return 0
    return None


def evaluate_positions(engine, moves, nodes):
    """Evaluation, best move and best line for every position of the game."""
    board = chess.Board()
    evals, best, lines = [], [], []
    limit = chess.engine.Limit(nodes=nodes)
    token = object()  # one game: the engine keeps its hash between positions
    for ply in range(len(moves) + 1):
        finished = final_score(board)
        if finished is not None:
            evals.append(finished)
            best.append(None)
            lines.append([])
        else:
            info = engine.analyse(board, limit, game=token)
            evals.append(format_score(info["score"]))
            line = info.get("pv", [])[:6]
            best.append(line[0].uci() if line else None)
            lines.append(line)
        if ply < len(moves):
            board.push(moves[ply])

    alternatives = {}
    for ply, position in critical_positions(moves, evals, best):
        others = [move for move in position.legal_moves if move != moves[ply]]
        info = engine.analyse(position, limit, game=token, root_moves=others)
        alternatives[ply] = format_score(info["score"])
    return evals, best, lines, alternatives


def win_loss(evals, ply, is_best):
    """(win probability after the move, probability lost by it), from the mover's view."""
    before, after = (win_percent(score_to_cp(evals[i])) for i in (ply, ply + 1))
    if ply % 2:
        before, after = 100 - before, 100 - after
    return after, 0.0 if is_best else max(0.0, before - after)


def critical_positions(moves, evals, best):
    """Good moves that could be 'great' or 'brilliant': only these need a second search."""
    board = chess.Board()
    in_book = True
    for ply, move in enumerate(moves):
        position = board.copy(stack=False)
        recapture = bool(ply) and board.is_capture(move) and move.to_square == moves[ply - 1].to_square
        simple_win = board.is_capture(move) and motifs.exchange_gain(board, move) >= 1
        board.push(move)
        in_book = in_book and motifs.book_key(board) in motifs.book()
        after, loss = win_loss(evals, ply, move.uci() == best[ply])
        if (not in_book and loss < EXCELLENT and after >= 40 and not recapture and not simple_win
                and not board.is_checkmate() and position.legal_moves.count() > 1):
            yield ply, position


def special_grade(board, move, ply, after, alternatives):
    """'Brilliant' or 'great', or None."""
    if ply not in alternatives:
        return None
    other = win_percent(score_to_cp(alternatives[ply]))
    if ply % 2:
        other = 100 - other
    if after >= 50 and other < 90 and after - other >= INACCURACY and motifs.is_sacrifice(board, move):
        return BRILLIANT
    return GREAT if after - other >= ONLY_MOVE else None


class Side:
    """Everything counted for one player during a game."""

    def __init__(self, timed):
        self.grades = Counter()
        self.phases = {key: [0, 0.0, 0] for key in "ome"}
        self.states = {key: [0, 0.0] for key in ("ahead", "even", "behind")}
        self.numbers = [[0, 0.0] for _ in range(MOVE_BUCKETS)]
        self.pieces = {key: [0, 0.0] for key in "PNBRQK"}
        self.clock = [[0, 0] for _ in range(len(CLOCK_LIMITS) + 1)] if timed else None
        self.time = {key: [0, 0.0] for key in "ome"} if timed else None
        self.tactics = {key: [0, 0] for key in ("fork", "pin", "mate")}
        self.hung = Counter()
        self.missed_chances = 0
        self.castled = None
        self.book = 0
        self.mate_open = False

    def result(self, accuracy):
        def pairs(table):
            return {key: [value[0], round(value[1], 1), *value[2:]] for key, value in table.items()}

        return {
            "acc": None if accuracy is None else round(accuracy, 1),
            "grades": [self.grades[key] for key in GRADES],
            "phases": pairs(self.phases),
            "states": pairs(self.states),
            "numbers": [[n, round(loss, 1)] for n, loss in self.numbers],
            "pieces": pairs(self.pieces),
            "clock": self.clock,
            "time": pairs(self.time) if self.time else None,
            "tactics": self.tactics,
            "hung": {chess.piece_symbol(kind).upper(): n for kind, n in self.hung.items()},
            "missed": self.missed_chances,
            "castled": self.castled,
            "book": self.book,
        }


def mate_distance(value, side):
    """Moves until the given side (0 = white) mates, or None."""
    if not isinstance(value, str) or value.startswith("#-") != (side == 1):
        return None
    return int(value.lstrip("#-"))


def count_tactics(player, board, move, line, ply, loss, evals):
    """Update found and missed tactics. Returns the names of the missed ones.

    A fork or pin is a chance if it is the engine's move and wins material. It is
    found if the played move is about as good, and missed if it is a mistake.
    """
    missed = []
    distance = mate_distance(evals[ply], ply % 2)
    if distance is not None and distance <= SHORT_MATE:
        kept = mate_distance(evals[ply + 1], ply % 2) is not None
        if not kept:
            player.tactics["mate"][1] += 1
            missed.append("mate")
        elif not player.mate_open:
            player.tactics["mate"][0] += 1
        player.mate_open = kept
        return missed  # with a mate on the board nothing else matters
    player.mate_open = False
    if not line or EXCELLENT <= loss < MISTAKE or not motifs.wins_material(board, line):
        return missed
    for name, test in (("fork", motifs.is_fork), ("pin", motifs.is_pin)):
        if test(board, line[0]):
            player.tactics[name][loss >= MISTAKE] += 1
            if loss >= MISTAKE:
                missed.append(name)
    return missed


def build_analysis(pgn, summary, evals, best, lines, alternatives):
    """Turn raw engine output into (index metrics, detail record)."""
    moves = list(pgn.mainline_moves())
    clocks = [node.clock() for node in pgn.mainline()]
    base, increment = parse_time_control(summary["tc"])
    wins = [win_percent(score_to_cp(value)) for value in evals]
    me = 0 if summary["color"] == "w" else 1
    sides = [Side(bool(base)), Side(bool(base))]
    san, grades, better, notes = [], [], {}, []
    left_book = None
    endgame = None
    swings, leader = 0, None
    previous_loss = 0.0

    board = chess.Board()
    for ply, move in enumerate(moves):
        side = ply % 2
        player = sides[side]
        best_move = chess.Move.from_uci(best[ply]) if best[ply] else None
        after, loss = win_loss(evals, ply, move == best_move)
        before = wins[ply] if side == 0 else 100 - wins[ply]
        part = phase(board, ply)
        san.append(board.san(move))
        only = board.legal_moves.count() == 1
        special = special_grade(board, move, ply, after, alternatives)
        missed = count_tactics(player, board, move, lines[ply], ply, loss, evals)
        piece = chess.piece_symbol(board.piece_type_at(move.from_square)).upper()
        if board.is_castling(move):
            player.castled = ["q" if board.is_queenside_castling(move) else "k", ply // 2 + 1]
        next_board = board.copy(stack=False)
        next_board.push(move)
        if left_book is None:
            if motifs.book_key(next_board) in motifs.book():
                player.book += 1
            else:
                left_book = side

        if left_book is None and loss < MISTAKE:
            grade = BOOK
        elif only:
            grade = FORCED
        else:
            grade = special or grade_by_loss(loss, move == best_move)
        grades.append(grade)
        player.grades[grade] += 1

        state = "ahead" if before >= AHEAD else "behind" if before <= BEHIND else "even"
        for table in (player.phases[part], player.states[state], player.pieces[piece],
                      player.numbers[min(MOVE_BUCKETS - 1, ply // 2 // MOVE_BUCKET)]):
            table[0] += 1
            table[1] += loss
        player.phases[part][2] += grade == LOSING

        if loss >= MISTAKE:
            reply = chess.Move.from_uci(best[ply + 1]) if best[ply + 1] else None
            hung = motifs.hung_piece(next_board, reply)
            if hung:
                player.hung[hung] += 1
                missed.append("hung")
            if previous_loss >= MISTAKE and before >= AHEAD:
                player.missed_chances += 1
                missed.append("chance")
        if loss >= INACCURACY and lines[ply]:
            better[ply] = line_san(board, lines[ply])

        if base:
            left = clocks[ply - 2] if ply >= 2 else base
            if left is not None:
                bucket = player.clock[clock_bucket(left / base)]
                bucket[0] += 1
                bucket[1] += grade == LOSING
                if clocks[ply] is not None:
                    player.time[part][0] += 1
                    player.time[part][1] += max(0.0, left - clocks[ply] + increment)

        if side == me and (grade in (LOSING, BRILLIANT, GREAT) or missed):
            notes.append([ply, grade, round(loss, 1), san[-1],
                          better[ply][0] if ply in better else None, missed])

        mine = wins[ply + 1] if me == 0 else 100 - wins[ply + 1]
        now = "me" if mine >= AHEAD else "opp" if mine <= BEHIND else leader
        swings += leader is not None and now != leader
        leader = now
        if endgame is None and phase(next_board, ply + 1) == "e":
            endgame = round(mine, 1)
        previous_loss = loss
        board = next_board

    accuracy = game_accuracy(wins)
    mine = [value if me == 0 else 100 - value for value in wins]
    metrics = {
        "me": sides[me].result(accuracy[me]),
        "opp": sides[1 - me].result(accuracy[1 - me]),
        "afterOpening": round(mine[OPENING_PLIES], 1) if len(mine) > OPENING_PLIES else None,
        # The last position is excluded: it only restates the result.
        "best": round(max(mine[:-1]), 1),
        "worst": round(min(mine[:-1]), 1),
        "final": round(mine[-1], 1),
        "swings": swings,
        "endgame": endgame,
        "endPhase": phase(board, len(moves)),
        "leftBook": None if left_book is None else "me" if left_book == me else "opp",
        "notes": notes,
    }
    detail = {
        "id": summary["id"],
        "moves": [move.uci() for move in moves],
        "san": san,
        "evals": evals,
        "wins": [round(value, 1) for value in wins],
        "best": best,
        "grades": "".join(grades),
        "better": {str(key): value for key, value in better.items()},
        "clocks": clocks if any(clock is not None for clock in clocks) else None,
    }
    return metrics, detail


def line_san(board, line):
    copy, result = board.copy(stack=False), []
    for move in line:
        result.append(copy.san_and_push(move))
    return result
