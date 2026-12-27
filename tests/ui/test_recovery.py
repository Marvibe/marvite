import json

from marvite import MarviteTest


class Recovery(MarviteTest):
    files = {"a.md": "one\n", "b.php": "<?php // caf\xe9\r\n".encode("latin-1"), "c.txt": "c\n"}

    def setUp(self):
        pass

    def drafts(self):
        return [json.loads(f.read_text()) for f in self.home.glob(".local/share/**/drafts/*.json")]

    def edit(self, name, text):
        self.app.open(self.dir / name)
        self.app.js("M.cm.replaceRange(args[0], { line: 0, ch: 0 }); await new Promise((r) => setTimeout(r, 1200))", text)

    def restart(self, *args):
        self.app.crash()
        type(self).start(*args) if args else self._start_as_usual()

    def _start_as_usual(self):
        from marvite import App

        type(self).app = App(self.home)

    def test_1_edits_survive_a_crash(self):
        self.edit("a.md", "unsaved ")
        self.edit("b.php", "\u2192")
        self.assertEqual(len(self.drafts()), 2)
        self.restart()
        self.app.wait("return $('#modal-title').offsetParent && $('#modal-title').textContent.startsWith('Restore')")
        text = self.app.js("return $('#modal-text').textContent")
        self.assertTrue("a.md" in text and "b.php" in text, text)
        self.app.click("#modal-ok")
        self.app.wait("return $$('.tab.dirty').length === 2")
        self.app.open(self.dir / "a.md")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "unsaved one\n")
        self.assertEqual((self.dir / "a.md").read_text(), "one\n")
        self.app.js("M.cm.undo()")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "one\n")
        self.app.js("M.cm.redo()")
        self.app.keys("Ctrl+S")
        self.app.wait("return $$('.tab.dirty').length === 1")
        self.assertEqual((self.dir / "a.md").read_text(), "unsaved one\n")
        self.app.open(self.dir / "b.php")
        self.assertEqual(self.app.js("return [M.cm.getValue(), M.state.file.encoding, M.state.file.eol]"), ["\u2192<?php // caf\xe9\n", "windows-1252", "crlf"])
        self.assertEqual([d["path"] for d in self.drafts()], [str(self.dir / "b.php")])

    def test_2_a_file_changed_or_deleted_meanwhile(self):
        self.edit("c.txt", "mine ")
        self.app.crash()
        (self.dir / "c.txt").write_text("theirs\n")
        (self.dir / "b.php").unlink()
        self._start_as_usual()
        self.app.wait("return $('#modal-title').offsetParent && $('#modal-title').textContent.startsWith('Restore')")
        self.app.click("#modal-ok")
        self.app.wait("return $('#modal-title').offsetParent && $('#modal-title').textContent === 'Changed since'")
        self.assertIn("c.txt", self.app.js("return $('#modal-text').textContent"))
        self.app.click("#modal-ok")
        self.app.open(self.dir / "c.txt")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "mine c\n")
        self.app.save()
        # The deleted file comes back when it is saved.
        self.app.js("await M.openFile(args[0]); M.cm.setValue('<?php')", str(self.dir / "b.php"))
        self.app.save()
        self.assertEqual((self.dir / "b.php").read_text(), "<?php")
        self.assertEqual(self.drafts(), [])

    def test_3_discarding_and_postponing(self):
        self.edit("a.md", "x")
        self.restart()
        self.app.wait("return $('#modal-title').offsetParent")
        self.app.click("#modal-cancel")
        self.assertEqual(len(self.drafts()), 1)
        self.restart()
        self.app.wait("return $('#modal-title').offsetParent")
        self.app.click("#modal-alt")
        self.app.wait("return $('#status-msg').textContent.includes('discarded')")
        self.assertEqual(self.drafts(), [])
        self.app.open(self.dir / "a.md")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "unsaved one\n")

    def test_4_closing_a_tab_without_saving_leaves_nothing_behind(self):
        self.edit("a.md", "x")
        self.assertEqual(len(self.drafts()), 1)
        self.app.keys("Ctrl+W")
        self.app.wait("return $('#modal-title').offsetParent")
        self.app.click("#modal-alt")
        self.app.wait("return !$$('.tab').length || !$$('.tab.dirty').length")
        self.app.js("await new Promise((r) => setTimeout(r, 300))")
        self.assertEqual(self.drafts(), [])

    def test_5_a_file_outside_any_project(self):
        out = self.home / "loose.txt"
        out.write_text("loose\n")
        self.app.js("await __TAURI__.core.invoke('open_external_file', { path: args[0] }); await M.openFile(args[0])", str(out))
        self.app.js("M.cm.replaceRange('x', { line: 0, ch: 0 }); await new Promise((r) => setTimeout(r, 1200))")
        self.restart()
        self.app.wait("return $('#modal-title').offsetParent && $('#modal-text').textContent.includes('loose.txt')")
        self.app.click("#modal-ok")
        self.app.wait("return M.state.file?.path.endsWith('loose.txt') && M.cm.getValue() === 'xloose\\n'")
        self.app.save()
        self.assertEqual(out.read_text(), "xloose\n")
