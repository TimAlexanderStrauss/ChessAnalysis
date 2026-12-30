"""Rules that name what happened on the board: tactics, sacrifices, book moves.

These are deliberately simple definitions. They will not match Chess.com's
counts exactly, because Chess.com does not publish its own.
"""
import hashlib
from functools import cache
from pathlib import Path

import chess

VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}
SLIDERS = (chess.BISHOP, chess.ROOK, chess.QUEEN)


def book_key(board):
    return hashlib.blake2b(board.epd().encode(), digest_size=6).hexdigest()


@cache
def book():
    return frozenset((Path(__file__).parent / "book.txt").read_text("ascii").split())


def captured_value(board, move):
    if board.is_en_passant(move):
        return 1
    piece = board.piece_type_at(move.to_square)
    return VALUE[piece] if piece else 0


def exchange_gain(board, move):
    """Material the side to move wins with this capture if both sides then recapture sensibly."""
    gain = captured_value(board, move)
    if move.promotion:
        gain += VALUE[move.promotion] - 1
    after = board.copy(stack=False)
    after.push(move)
    return gain - best_recapture(after, move.to_square)


def best_recapture(board, square):
    captures = [m for m in board.generate_legal_captures(to_mask=chess.BB_SQUARES[square])]
    if not captures:
        return 0
    cheapest = min(captures, key=lambda m: VALUE[board.piece_type_at(m.from_square)])
    return max(0, exchange_gain(board, cheapest))


def is_fork(board, move):
    """The moved piece attacks at least two targets worth taking and cannot simply be captured."""
    after = board.copy(stack=False)
    after.push(move)
    us = board.turn
    own = VALUE[after.piece_type_at(move.to_square)]
    targets = 0
    for square in after.attacks(move.to_square) & after.occupied_co[not us]:
        kind = after.piece_type_at(square)
        if kind == chess.PAWN:
            continue
        if kind == chess.KING or VALUE[kind] > own or not after.is_attacked_by(not us, square):
            targets += 1
    return targets >= 2 and best_recapture(after, move.to_square) == 0


def is_pin(board, move):
    """The moved line piece newly pins an enemy piece to its king."""
    if board.piece_type_at(move.from_square) not in SLIDERS:
        return False
    after = board.copy(stack=False)
    after.push(move)
    us = board.turn
    for square in after.attacks(move.to_square) & after.occupied_co[not us]:
        if after.piece_type_at(square) in (chess.KING, chess.PAWN) or not after.is_pinned(not us, square):
            continue
        if move.to_square in after.pin(not us, square) and not board.is_pinned(not us, square):
            return True
    return False


def hung_piece(board, reply):
    """Piece type lost at once to the engine's reply, if that reply wins a piece."""
    if reply is None or not board.is_capture(reply) or board.is_en_passant(reply):
        return None
    kind = board.piece_type_at(reply.to_square)
    return kind if kind != chess.PAWN and exchange_gain(board, reply) >= 2 else None


def is_sacrifice(board, move):
    """The move offers a piece: capturing it wins at least two points more than the move took.

    A piece that could already be won before the move does not count, unless it
    is the one that moved: leaving something hanging is not a sacrifice.
    """
    if board.piece_type_at(move.from_square) == chess.KING:
        return False
    taken = captured_value(board, move)
    after = board.copy(stack=False)
    after.push(move)
    before = board.copy(stack=False)
    before.turn = not board.turn
    before.ep_square = None
    for reply in after.generate_legal_captures():
        if after.piece_type_at(reply.to_square) in (None, chess.PAWN):
            continue
        if exchange_gain(after, reply) - taken < 2:
            continue
        if reply.to_square == move.to_square or not hangs(before, reply.to_square):
            return True
    return False


def hangs(board, square):
    """The side to move can win at least two points by capturing on the square."""
    return any(exchange_gain(board, move) >= 2
               for move in board.generate_legal_captures(to_mask=chess.BB_SQUARES[square]))


def wins_material(board, line):
    """The engine's line gains the side to move at least two points."""
    def balance(position):
        return sum(value * (len(position.pieces(kind, board.turn)) - len(position.pieces(kind, not board.turn)))
                   for kind, value in VALUE.items())

    after = board.copy(stack=False)
    for move in line:
        after.push(move)
    return after.is_checkmate() or balance(after) - balance(board) >= 2
