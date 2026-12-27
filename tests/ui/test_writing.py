import json
import shutil
import subprocess
import unittest

from marvite import MarviteTest

PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
    b"\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82"
)


class Editing(MarviteTest):
    """Tests that type into a markdown file, each starting from its own text."""

    files = {"a.md": "x\n", "code.py": "a = 1\n", "docs/b.md": "x\n", "plain.txt": "helo wrld\n"}

    def text(self, value=None, at=(0, 0), end=None):
        if value is None:
            return self.app.js("return M.cm.getValue()")
        self.app.js("M.cm.setValue(args[0]); M.cm.setSelection({ line: args[1][0], ch: args[1][1] }, { line: args[2][0], ch: args[2][1] }); M.cm.focus()", value, at, end or at)

    def setUp(self):
        super().setUp()
        self.app.open(self.dir / "a.md")

    def menu(self, label):
        self.app.wait("return $$('#menu:not(.hidden) .menu-item').some((m) => m.firstChild.textContent === args[0])", label)
        self.app.js("$$('.menu-item').find((m) => m.firstChild.textContent === args[0]).click()", label)

    def test_line_numbers_are_remembered_for_text_and_code_separately(self):
        on = "return [$('#line-numbers-toggle').checked, !!$('.CodeMirror-code .CodeMirror-linenumber')]"
        self.assertEqual(self.app.js(on), [False, False])
        self.app.click("#line-numbers-toggle")
        self.assertEqual(self.app.js(on), [True, True])
        self.app.open(self.dir / "code.py")
        self.assertEqual(self.app.js(on), [True, True])
        self.app.click("#line-numbers-toggle")
        self.assertEqual(self.app.js(on), [False, False])
        self.app.open(self.dir / "a.md")
        self.assertEqual(self.app.js(on), [True, True])
        box = self.app.js("const r = $('.CodeMirror-line').getBoundingClientRect(); return [r.x + 40, r.y + 5]")
        self.app.click_at(*box, button=2)
        self.menu("Line numbers")
        self.assertEqual(self.app.js(on), [False, False])

    def test_bold_italic_code_and_link(self):
        for key, start, sel, want in [
            ("Ctrl+B", "one two", ((0, 4), (0, 7)), "one **two**"),
            ("Ctrl+B", "one **two**", ((0, 6), (0, 9)), "one two"),
            ("Ctrl+B", "one **two**", ((0, 4), (0, 11)), "one two"),
            ("Ctrl+B", "one two", ((0, 5), (0, 5)), "one **two**"),
            ("Ctrl+I", "one **two**", ((0, 6), (0, 9)), "one ***two***"),
            ("Ctrl+I", "***two***", ((0, 3), (0, 6)), "**two**"),
            ("Ctrl+I", "- one\n- two ", ((0, 0), (1, 6)), "- *one*\n- *two* "),
            ("Ctrl+E", "one two", ((0, 0), (0, 3)), "`one` two"),
            ("Ctrl+E", "a\nb", ((0, 0), (1, 1)), "```\na\nb\n```"),
            ("Ctrl+K", "see it", ((0, 4), (0, 6)), "see [it]()"),
            ("Ctrl+K", "https://a.b/c", ((0, 0), (0, 13)), "[](https://a.b/c)"),
        ]:
            with self.subTest(key=key, start=start):
                self.text(start, *sel)
                self.app.keys(key)
                self.assertEqual(self.text(), want)
                self.app.js("M.cm.undo()")
                self.assertEqual(self.text(), start)
        self.text("")
        self.app.keys("Ctrl+B", "hi")
        self.assertEqual(self.text(), "**hi**")

    def test_headings(self):
        self.text("title", (0, 3))
        self.app.keys("Ctrl+Alt+2")
        self.assertEqual(self.text(), "## title")
        self.app.keys("Ctrl+Alt+1")
        self.assertEqual(self.text(), "# title")
        self.app.keys("Ctrl+Alt+1")
        self.assertEqual(self.text(), "title")

    def test_table_keys(self):
        self.text("| a | b |\n|---|--:|\n| 1 | 2 |\n", (0, 2))
        self.app.keys("Tab", "long", "Tab", "Tab", "Tab", "x\\|y")
        self.assertEqual(self.text(), "| a   | long |\n| --- | ---: |\n| 1   |    2 |\n| x\\|y    |      |\n")
        self.app.keys("Enter")
        self.assertEqual(self.app.js("return M.cm.lineCount()"), 6)
        self.app.keys("Enter", "after")
        self.assertEqual(self.text(), "| a    | long |\n| ---- | ---: |\n| 1    |    2 |\n| x\\|y |      |\n\nafter\n")

    def test_typing_a_table_by_hand(self):
        self.text("", (0, 0))
        self.app.keys("| a | b |", "Enter", "|---|---|", "Enter", "1", "Tab", "2")
        self.assertEqual(self.text().splitlines(), ["| a   | b   |", "| --- | --- |", "| 1   | 2    |"])

    def test_table_menu(self):
        table = "> | a | b |\n> |---|---|\n> | 1 | 2 |\n> | 3 | 4 |"
        for label, want in {
            "Insert row below": ["| a   | b   |", "| --- | --- |", "| 1   | 2   |", "|     |     |", "| 3   | 4   |"],
            "Move row down": ["| a   | b   |", "| --- | --- |", "| 3   | 4   |", "| 1   | 2   |"],
            "Delete row": ["| a   | b   |", "| --- | --- |", "| 3   | 4   |"],
            "Insert column left": ["|     | a   | b   |", "| --- | --- | --- |", "|     | 1   | 2   |", "|     | 3   | 4   |"],
            "Move column right": ["| b   | a   |", "| --- | --- |", "| 2   | 1   |", "| 4   | 3   |"],
            "Delete column": ["| b   |", "| --- |", "| 2   |", "| 4   |"],
            "Align column center": ["|  a  | b   |", "| :-: | --- |", "|  1  | 2   |", "|  3  | 4   |"],
        }.items():
            with self.subTest(label):
                self.text(table, (2, 5))
                self.app.click("#status-table")
                self.menu(label)
                self.assertEqual(self.text().splitlines(), ["> " + l for l in want])
        self.text("```\n| a |\n|---|\n```", (1, 2))
        self.assertIsNone(self.app.js("return $('#status-table').offsetParent"))

    def test_insert_table(self):
        self.text("above\nbelow", (0, 5))
        self.app.click("#status-markdown")
        self.menu("Insert table…")
        self.app.wait("return $('#modal-title').offsetParent")
        self.app.js("$$('#modal-fields input')[0].value = '2'; $$('#modal-fields input')[1].value = '1'")
        self.app.click("#modal-ok")
        self.app.wait("return $$('#preview table').length === 1")
        self.assertEqual(self.text(), "above\n\n| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |\n\nbelow")

    def test_pasted_images_are_stored_next_to_the_document(self):
        self.app.open(self.dir / "docs/b.md")
        self.text("", (0, 0))
        self.app.js(
            """const d = new DataTransfer(); d.items.add(new File([new Uint8Array(args[0])], 'image.png', { type: 'image/png' }));
            const e = new Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(e, 'clipboardData', { value: d });
            $('.CodeMirror-code').dispatchEvent(e)""",
            list(PNG),
        )
        self.app.wait("return M.cm.getValue()")
        self.assertRegex(self.text(), r"^!\[(image-[\d-]+)\]\(images/\1\.png\)$")
        [file] = (self.dir / "docs/images").glob("image-*")
        self.assertEqual(file.read_bytes(), PNG)
        self.app.wait("const i = $('#preview img'); return i && i.complete && i.naturalWidth === 1")

    @unittest.skipUnless(shutil.which("xclip"), "needs xclip")
    def test_the_real_clipboard(self):
        photo = self.home / "copied photo.png"
        photo.write_bytes(PNG)
        cases = {
            "image/png": (PNG, r"^!\[(image-[\d-]+)\]\(images/\1\.png\)$"),
            "text/uri-list": ((photo.as_uri() + "\r\n").encode(), r"^!\[copied-photo\]\(images/copied-photo\.png\)$"),
        }
        for kind, (data, want) in cases.items():
            with self.subTest(kind):
                self.text("")
                owner = subprocess.Popen(["xclip", "-quiet", "-selection", "clipboard", "-t", kind], stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
                try:
                    owner.stdin.write(data)
                    owner.stdin.close()
                    self.app.js("await new Promise((r) => setTimeout(r, 300))")
                    self.app.keys("Ctrl+V")
                    self.app.wait("return M.cm.getValue()")
                    self.assertRegex(self.text(), want)
                finally:
                    owner.kill()
                    owner.wait()

    def test_dropped_images(self):
        outside = self.home / "My photo.png"
        outside.write_bytes(PNG)
        inside = self.dir / "pics (1)" / "in.png"
        inside.parent.mkdir()
        inside.write_bytes(PNG + b" ")
        self.app.open(self.dir / "docs/b.md")
        self.text("start\nend", (1, 0))
        drop = """const c = M.cm.charCoords({ line: 0, ch: 5 }, 'window'), r = devicePixelRatio;
            await M.handleDrop({ type: 'drop', paths: args, position: { x: c.left * r, y: (c.top + 5) * r } })"""
        self.app.js(drop, str(outside), str(inside))
        self.app.wait("return M.cm.getValue().includes('](')")
        self.assertEqual(self.text(), "start![My-photo](images/My-photo.png)\n![in](../pics%20%281%29/in.png)\nend")
        self.app.wait("return $$('#preview img').length === 2 && $$('#preview img').every((i) => i.complete && i.naturalWidth === 1)")
        # Without a document that can hold it, a picture is refused and nothing opens.
        self.app.open(self.dir / "code.py")
        self.app.js(drop, str(outside))
        self.assertIn("Open a markdown file first", self.app.status())
        self.assertEqual(self.app.js("return M.cm.getValue()"), "a = 1\n")

    def test_spelling(self):
        marked = "return $$('.spell-error').map((e) => e.textContent)"
        self.text("Hello wrold, see `wrold` and https://wrold.com, HTTP_wrold, myWrold.\n\n```js\nwrold\n```\n[wrold](wrold.md) teh", (0, 0))
        self.app.wait(marked + ".length === 3")
        self.assertEqual(self.app.js(marked), ["wrold", "wrold", "teh"])
        box = self.app.js("const r = $('.spell-error').getBoundingClientRect(); return [r.x + 10, r.y + 5]")
        self.app.click_at(*box, button=2)
        self.menu("world")
        self.assertTrue(self.text().startswith("Hello world, see `wrold`"))
        self.app.wait(marked + ".length === 2")
        box = self.app.js("const r = $('.spell-error').getBoundingClientRect(); return [r.x + 10, r.y + 5]")
        self.app.click_at(*box, button=2)
        self.menu("Add “wrold” to dictionary")
        self.app.wait(marked + ".length === 1")
        [words] = self.home.glob(".config/**/dictionary.txt")
        self.assertEqual(words.read_text(), "wrold\n")
        self.app.click("#status-spelling")
        self.menu("Check spelling")
        self.app.wait("return $('#status-spelling').textContent === 'Spelling: off' && !$('.spell-error')")
        self.app.open(self.dir / "plain.txt")
        self.app.click("#status-spelling")
        self.menu("Check spelling")
        self.app.wait(marked + ".join() === 'helo,wrld'")

    def test_the_editor_menu_copies_and_pastes(self):
        self.text("copy me", (0, 0), (0, 4))
        box = self.app.js("const c = M.cm.charCoords({ line: 0, ch: 2 }, 'window'); return [c.left, c.top + 8]")
        self.app.click_at(*box, button=2)
        self.menu("Copy")
        self.app.js("M.cm.setCursor(0, 7)")
        box = self.app.js("const c = M.cm.charCoords({ line: 0, ch: 7 }, 'window'); return [c.left + 3, c.top + 8]")
        self.app.click_at(*box, button=2)
        self.menu("Paste")
        self.app.wait("return M.cm.getValue() === 'copy mecopy'")


SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "type": "object",
    "required": ["name"],
    "properties": {"name": {"type": "string"}, "port": {"$ref": "defs/port.json"}},
}


class Json(MarviteTest):
    files = {
        "a.json": '{"name":"x","port":70000,\n"n":1.0,"n":2}\n',
        "own.json": '{\n  "$schema": "./schema.json",\n  "name": 1\n}\n',
        "web.json": '{ "$schema": "https://example.com/s.json" }\n',
        "schema.json": json.dumps(SCHEMA),
        "defs/port.json": '{"type": "integer", "maximum": 65535}',
    }
    button = "return $('.jv-schema').textContent"

    def test_format_and_minify(self):
        self.app.open(self.dir / "a.json")
        tool = "$$('.jv-tool').find((b) => b.textContent === args[0]).click()"
        self.app.js(tool, "Format")
        self.app.wait("return M.cm.getValue().startsWith('{\\n')")
        self.assertEqual(self.app.js("return M.cm.getValue()"), '{\n  "name": "x",\n  "port": 70000,\n  "n": 1.0,\n  "n": 2\n}\n')
        self.app.js(tool, "Minify")
        self.assertEqual(self.app.js("return M.cm.getValue()"), '{"name":"x","port":70000,"n":1.0,"n":2}\n')
        self.app.js("while (M.cm.historySize().undo) M.cm.undo()")

    def test_schema_named_in_the_file(self):
        self.app.open(self.dir / "own.json")
        self.app.wait(self.button + " === 'Schema: 1'")
        self.app.click(".jv-problem")
        self.app.wait("return M.cm.getCursor().line === 2")
        self.app.js("M.cm.replaceRange('\"ok\"', { line: 2, ch: 10 }, { line: 2, ch: 11 })")
        self.app.wait(self.button + " === 'Schema ✓'")
        self.app.js("M.cm.undo()")
        self.app.open(self.dir / "web.json")
        self.app.wait("return $('.jv-schema').title.includes('on the web')")

    def test_schema_chosen_for_a_file(self):
        self.app.js(
            """const s = await __TAURI__.core.invoke('get_project_settings');
            await __TAURI__.core.invoke('save_project_settings', { settings: { ...s, schemas: { '/a.json': '/schema.json' } } });
            await M.openProject(M.state.project.path)"""
        )
        self.app.open(self.dir / "a.json")
        self.app.wait(self.button + " === 'Schema: 1'")
        self.assertIn("65535", self.app.js("return $('.jv-problem').textContent"))
        # A change to a file the schema refers to counts at once.
        (self.dir / "defs/port.json").write_text('{"type": "integer"}')
        self.app.wait(self.button + " === 'Schema ✓'")
        self.app.js("$('.jv-schema').click()")
        self.app.js("$$('.menu-item').find((m) => m.textContent === 'Stop checking').click()")
        self.app.wait(self.button + " === 'Schema'")
        self.assertEqual(json.loads((self.dir / ".marvite/settings.json").read_text())["schemas"], {})
