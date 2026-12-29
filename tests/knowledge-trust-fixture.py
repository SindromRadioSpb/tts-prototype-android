"""Synthetic-only fixture for tests/knowledge-trust-browser.cjs. No live mode."""
import contextlib
import json
from pathlib import Path
import re
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "knowledge-local"))
from bridge import Bridge, Library
from catalog_db import append_page, atom, connect, digest


class FixtureBridge(Bridge):
    # Linux keeps an accepted socket in TIME_WAIT after program exit. Rebind
    # only our own ephemeral port, with no Windows address sharing.
    allow_reuse_address = sys.platform != "win32"


def reply(**message):
    # IPC pipe to the isolated test runner only. Never send a code over HTTP.
    print(json.dumps(message), flush=True)


def main():
    if sys.stdout.isatty() or len(sys.argv) != 5:
        raise ValueError("test harness only")
    origin, directory, port, profile = sys.argv[1:]
    port = int(port)
    if port == 47839 or (port != 0 and not 1024 <= port <= 65535):
        raise ValueError('test port')
    root = Path(directory).resolve(strict=True)
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{4,5}", origin):
        raise ValueError("test origin")
    if root.parent != (ROOT / ".tmp").resolve() or not root.name.startswith("trust-test-"):
        raise ValueError("test folder")
    if profile not in ("original","alternate"):
        raise ValueError("test profile")
    data = root / ("synthetic-pc-" + profile)
    data.mkdir(exist_ok=True)
    if data.is_symlink() or data.resolve().parent != root:
        raise ValueError("test folder")
    body = "שלום עולם. תעשיית הנייר בישראל. syntheticpassage"
    sha = digest(body.encode())
    with contextlib.closing(connect(data)) as db, db:
        if not db.execute("SELECT 1 FROM docs WHERE sha=?", (sha,)).fetchone():
            db.execute("""INSERT INTO docs(sha, title, author, format, active, count, document_id, edition_id)
                VALUES(?, 'SyntheticPrivateTitle', 'Test', 'txt', 1, 1, ?, ?)""",
                       (sha, "12345678-1234-4234-8234-123456789abc", "12345678-1234-4234-8234-123456789def"))
            append_page(db, sha, 0, "txt:1", None, body, 0)
    atom(data / "text-status.json", {"state":"ready", "counts":{"ready":1}, "pages":1, "documents":1})
    library = Library(data, root / "synthetic.csv")
    # The client must be able to release the port and restart immediately.
    # Do not probe an already running helper. A failed bind fails the fixture.
    try:
        httpd = FixtureBridge(library, port=port, origin=origin)
    except OSError:
        library.engine.close()
        reply(error="port-in-use")
        return
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        deadline = time.monotonic() + 40
        while not library.engine.lex.ready and time.monotonic() < deadline:
            time.sleep(.05)
        if httpd.server_port == 47839:
            raise RuntimeError("reserved client port")
        if not library.engine.lex.ready:
            raise RuntimeError("local lexical engine")
        reply(ready=True,port=httpd.server_port)
        for line in sys.stdin:
            command = line.strip()
            if command == "stop":
                break
            if command == "pair":
                reply(code=library.access.issue())
            elif command == "revoke":
                library.access.revoke_all()
                reply(ok=True)
            elif command == "expire":
                with library.access.lock:
                    library.access.sessions.clear()
                reply(ok=True)
            else:
                raise ValueError("bad command")
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
