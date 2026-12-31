# ChessAnalysis

Holt automatisch deine Partien von Chess.com und Lichess, analysiert sie mit Stockfish und zeigt Auswertungen und Statistiken auf einer eigenen Webseite. Kostenlos, ohne Login und ohne manuellen Export.

## So funktioniert es

1. Ein GitHub-Workflow fragt laut Zeitplan viermal pro Stunde (GitHub lässt viele Termine aus) die öffentlichen Schnittstellen von Chess.com und Lichess nach neuen Partien.
2. Stockfish 17.1 bewertet jede Stellung der noch nicht analysierten Partien.
3. Die Ergebnisse landen als JSON in `data/`, die Webseite wird neu veröffentlicht.

Beim ersten Mal sind viele Partien offen. Jeder Lauf rechnet dann etwa 20 Minuten, veröffentlicht den Zwischenstand und startet sich selbst neu, bis alles fertig ist. Rating, Eröffnungen und Ergebnisse sind schon nach dem ersten Lauf vollständig.

**Neue Partien laden:** Der Knopf auf der Seite holt neue Partien sofort direkt von Chess.com und Lichess. Sie zählen dann schon bei Rating, Ergebnissen und Eröffnungen mit und bleiben in diesem Browser gespeichert. Chess.com liefert zwischengespeicherte Antworten teils über 10 Minuten lang aus, eine gerade beendete Partie kann also verspätet erscheinen. Deshalb sucht die Seite 15 Minuten lang weiter. Die Engine-Analyse kommt mit dem nächsten automatischen Lauf, oder sofort über **Actions → Partien aktualisieren → Run workflow**.

## Einrichten

1. Das Repository muss öffentlich sein, damit GitHub Pages kostenlos ist.
2. **Settings → Pages → Source** auf **GitHub Actions** stellen.
3. In `config.json` die Benutzernamen eintragen. Jede Änderung auf `main` startet den Workflow. Von Hand geht es unter **Actions → Partien aktualisieren → Run workflow**.

## Einstellungen in `config.json`

| Feld | Bedeutung |
| --- | --- |
| `username` | Chess.com-Benutzername, leer lassen zum Abschalten. Ein anderer Name löscht die bisherigen Daten dieser Plattform und baut sie neu auf. |
| `lichess_username` | Dasselbe für Lichess. |
| `since` | Frühester Monat, zum Beispiel `"2024-01"`. `null` heißt alle Partien. |
| `analyze_months` | Nur Partien der letzten n Monate bekommen eine Engine-Analyse. `null` heißt alle. |
| `analyze_always` | Diese Bedenkzeiten werden unabhängig vom Alter und zuerst analysiert. Möglich sind `ultra`, `bullet`, `blitz`, `rapid`, `classical` und `daily` (Fernschach). |
| `nodes_per_position` | Rechentiefe. Eine Änderung gilt nur für Partien, die noch nicht analysiert sind. |

## Was die Zahlen bedeuten

- **Gewinnchance** und **Genauigkeit** folgen den [offenen Formeln von Lichess](https://lichess.org/page/accuracy). Sie weichen von der Genauigkeit auf Chess.com ab, deren Formel nicht öffentlich ist.
- **Ungenauigkeit, Fehler, Patzer:** Der Zug kostet mindestens 5, 10 oder 20 Prozentpunkte Gewinnchance. Das sind die von [Chess.com veröffentlichten Grenzen](https://support.chess.com/en/articles/8572705-how-are-moves-classified-what-is-a-blunder-or-brilliant-etc). Chess.com passt die Gewinnchance zusätzlich an das Rating an.
- **Brillant (!!):** ein korrektes Figurenopfer. **Stark (!):** Jeder andere Zug wäre mindestens 15 Punkte schlechter. Beides sind eigene, einfachere Regeln.
- **Endspiel** beginnt, wenn höchstens sechs Figuren außer Königen und Bauern auf dem Brett sind. Die **Eröffnung** sind die ersten zehn Züge.
- **Buch** sind alle Stellungen aus benannten Eröffnungen (Lichess-Datensatz). Wer davon abweicht, hat nicht unbedingt schlecht gespielt.
- **Gegner** ist der Vergleichswert aus deinen eigenen Partien, also Spieler deiner Stärke.
- **Verlassene Partien** sind Niederlagen. Die Übersicht zeigt zusätzlich, wie die Ausbeute aussähe, wenn sie mit der Gewinnchance ihrer letzten Stellung zählten. Sie einfach wegzulassen würde beschönigen, weil manche schon verloren waren.
- **±** ist die statistische Unsicherheit (95 %). Bei 20 Partien liegt sie bei rund 20 Prozentpunkten.

Varianten wie Chess960 und Partien, die ohne Ergebnis abgebrochen wurden, sowie Partien gegen Computer auf Lichess werden nicht erfasst.

Ratings von Chess.com und Lichess sind verschiedene Skalen und werden deshalb getrennt gezeigt. Alle anderen Auswertungen lassen sich zusammen oder je Plattform ansehen.

## Lokal ausführen

Dieselbe Analyse läuft auch auf dem eigenen Rechner, zum Beispiel für größere Tiefe (Python ab 3.12, [Stockfish](https://stockfishchess.org/download/)):

```bash
pip install -r requirements.txt
python -m pipeline.update --engine PFAD/ZU/stockfish --minutes 60
```

Danach `data/` committen und pushen. Bereits analysierte Partien rechnet der Workflow nicht noch einmal.

Tests:

```bash
pip install pytest
python -m pytest -q
PYTHON=python node --test tests/stats.test.mjs
```

## Herkunft fremder Teile

- Figuren (`site/pieces`): Colin M. L. Burnett, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
- Eröffnungsbuch (`pipeline/book.txt`): erzeugt aus [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (CC0)
- [Stockfish](https://github.com/official-stockfish/Stockfish) und [python-chess](https://github.com/niklasf/python-chess) (GPL-3.0) werden beim Ausführen geladen

Kein Angebot von Chess.com oder Lichess und mit keinem von beiden verbunden.
