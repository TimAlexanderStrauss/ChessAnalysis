"""HTTP access shared by both chess sites."""
import http.client
import time
import urllib.error
import urllib.request

USER_AGENT = "schach-analyse/1.0 (GitHub Actions)"


class FetchError(RuntimeError):
    pass


def fetch(url, accept="application/json", attempts=4, pause=5.0, limit_pause=61.0):
    """GET a document as text. Requests are made one at a time, as both sites ask."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
    for attempt in range(1, attempts + 1):
        wait = pause * attempt
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            if error.code in (404, 410):
                raise FetchError(f"Nicht gefunden: {url}") from error
            if error.code != 429 and error.code < 500 or attempt == attempts:
                raise FetchError(f"HTTP {error.code} für {url}") from error
            if error.code == 429:
                wait = limit_pause  # Lichess asks for a full minute
        except (OSError, http.client.HTTPException) as error:
            if attempt == attempts:
                raise FetchError(f"Keine Verbindung zu {url}: {error}") from error
        time.sleep(wait)
