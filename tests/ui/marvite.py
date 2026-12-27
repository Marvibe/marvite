"""Drives a real Marvite window through WebKitWebDriver, with nothing but Python's standard library."""

import json
import os
import pathlib
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
BINARY = os.environ.get("MARVITE_BIN", str(ROOT / "target/debug/marvite"))
ELEMENT = "element-6066-11e4-a52e-4f735466cecf"
KEYS = {
    "Enter": "\ue007", "Escape": "\ue00c", "Tab": "\ue004", "Down": "\ue015", "F3": "\ue033",
    "Shift": "\ue008", "Ctrl": "\ue009", "Alt": "\ue00a",
}


class App:
    """One running window. Its home folder, and so all its settings, is a temporary one."""

    def __init__(self, home, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("XDG_")}
        env.update(
            HOME=str(home),
            TAURI_AUTOMATION="true",
            TAURI_WEBVIEW_AUTOMATION="true",
            WEBKIT_DISABLE_COMPOSITING_MODE="1",
            # Keeps the tests apart from a Marvite that is already open: it would take over the files.
            DBUS_SESSION_BUS_ADDRESS="disabled:",
        )
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            env["WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS"] = "1"
        # Another test run may take the free port first; the driver exits then.
        for _ in range(5):
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                self.port = s.getsockname()[1]
            self.driver = subprocess.Popen(
                ["WebKitWebDriver", f"--port={self.port}"], env=env, stdout=subprocess.DEVNULL, start_new_session=True
            )
            self._wait_for_driver()
            if self.driver.poll() is None:
                break
        options = {"binary": BINARY, "args": [str(a) for a in args]}
        caps = {"capabilities": {"alwaysMatch": {"webkitgtk:browserOptions": options}}}
        self.session = self._call("POST", "/session", caps)["sessionId"]
        self.wait("return !!window.Marvite")

    def _wait_for_driver(self):
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", self.port), 1).close()
                return
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("WebKitWebDriver did not start")

    def _call(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data, {"content-type": "application/json"}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.load(res)["value"]
        except urllib.error.HTTPError as e:
            raise RuntimeError(e.read().decode()) from None

    def _do(self, method, path, body=None):
        return self._call(method, f"/session/{self.session}{path}", body)

    def js(self, code, *args):
        """Runs an async function body in the page. `M` is window.Marvite, `$` finds an element."""
        script = (
            "const done = arguments[arguments.length - 1]; const args = [...arguments].slice(0, -1);"
            "const M = window.Marvite, $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];"
            f"(async () => {{ {code} }})().then((v) => done({{ ok: v }}), (e) => done({{ error: String(e) }}));"
        )
        res = self._do("POST", "/execute/async", {"script": script, "args": list(args)})
        if "error" in res:
            raise AssertionError(res["error"])
        return res.get("ok")

    def wait(self, code, *args, seconds=10):
        """Waits until the code returns something truthy, and returns that."""
        end = time.time() + seconds
        while True:
            value = self.js(code, *args)
            if value:
                return value
            if time.time() > end:
                raise AssertionError(f"Timed out waiting for: {code}\nStatus: {self.js('return $(`#status-msg`).textContent')}")
            time.sleep(0.05)

    def keys(self, *keys):
        """Types text, or presses named keys; "Ctrl+Shift+F" holds the modifiers."""
        actions = []
        for key in keys:
            parts = key.split("+") if len(key) > 1 and key.split("+")[0] in KEYS else [key] if key in KEYS else list(key)
            chord = [KEYS.get(p, p.lower() if len(parts) > 1 and "+" in key else p) for p in parts]
            if "+" in key and len(key) > 1:
                actions += [{"type": "keyDown", "value": c} for c in chord]
                actions += [{"type": "keyUp", "value": c} for c in reversed(chord)]
            else:
                for c in chord:
                    press = [{"type": "keyDown", "value": c}, {"type": "keyUp", "value": c}]
                    # The driver sends the key a character is on, so "|" needs Shift as on a real keyboard.
                    if c == "|":
                        press = [{"type": "keyDown", "value": KEYS["Shift"]}, *press, {"type": "keyUp", "value": KEYS["Shift"]}]
                    actions += press
        self._do("POST", "/actions", {"actions": [{"type": "key", "id": "kb", "actions": actions}]})

    def click(self, selector, button=0):
        box = self.js("const r = $(args[0]).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]", selector)
        self.click_at(*box, button=button)

    def click_at(self, x, y, button=0):
        steps = [
            {"type": "pointerMove", "duration": 0, "x": round(x), "y": round(y)},
            {"type": "pointerDown", "button": button},
            {"type": "pointerUp", "button": button},
        ]
        self._do("POST", "/actions", {"actions": [{"type": "pointer", "id": "mouse", "actions": steps}]})

    def project(self, path):
        self.js("await M.openProject(args[0])", str(path))

    def open(self, path):
        self.js("await M.openFile(args[0])", str(path))

    def save(self):
        self.keys("Ctrl+S")
        self.wait("return !M.state.file.metaDirty && M.cm.isClean(M.state.file.cleanGen)")

    def status(self):
        return self.js("return $('#status-msg').textContent")

    def screenshot(self, file):
        import base64

        pathlib.Path(file).write_bytes(base64.b64decode(self._do("GET", "/screenshot")))

    def close(self):
        try:
            self._do("DELETE", "")
        except Exception:
            pass
        self._stop()

    def crash(self):
        """Kills the window without giving it a chance to save anything."""
        for pid in self._app_pids():
            os.kill(pid, signal.SIGKILL)
        self._stop()

    def _app_pids(self):
        found = []
        for proc in pathlib.Path("/proc").glob("[0-9]*"):
            try:
                parent = int((proc / "stat").read_text().rsplit(")", 1)[1].split()[1])
                if parent == self.driver.pid:
                    found.append(int(proc.name))
            except (OSError, ValueError):
                pass
        return found

    def _stop(self):
        try:
            # The driver's whole group, so no window outlives a failed test.
            os.killpg(self.driver.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        self.driver.wait()


class MarviteTest(unittest.TestCase):
    """Gives each test class one window, with a home folder and a project of its own."""

    files = {}

    @classmethod
    def setUpClass(cls):
        cls.home = pathlib.Path(tempfile.mkdtemp(prefix="marvite-test-")).resolve()
        cls.addClassCleanup(shutil.rmtree, cls.home, ignore_errors=True)
        cls.dir = cls.home / "project"
        for name, content in cls.files.items():
            file = cls.dir / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content if isinstance(content, bytes) else content.encode())
        cls.app = None
        cls.addClassCleanup(lambda: cls.app and cls.app.close())
        cls.start()

    @classmethod
    def start(cls, *args):
        cls.app = App(cls.home, *args)
        if not args:
            cls.app.project(cls.dir)

    def setUp(self):
        self.app.js("$('#modal-cancel').offsetParent && $('#modal-cancel').click()")
