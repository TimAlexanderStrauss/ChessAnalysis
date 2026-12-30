"""Build pipeline/book.txt from the Lichess openings dataset (CC0).

    python tools/build_book.py a.tsv b.tsv c.tsv d.tsv e.tsv

Source: https://github.com/lichess-org/chess-openings
The file holds one short hash per position that occurs in a named opening line.
"""
import csv
import io
import sys
from pathlib import Path

import chess
import chess.pgn

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from pipeline.motifs import book_key  # noqa: E402

keys = set()
for name in sys.argv[1:]:
    with open(name, encoding="utf-8") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            board = chess.Board()
            for move in chess.pgn.read_game(io.StringIO(row["pgn"])).mainline_moves():
                board.push(move)
                keys.add(book_key(board))
target = Path(__file__).resolve().parent.parent / "pipeline" / "book.txt"
target.write_text("\n".join(sorted(keys)) + "\n", encoding="ascii")
print(f"{len(keys)} Stellungen")
