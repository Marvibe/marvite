from marvite import MarviteTest


class Tabs(MarviteTest):
    files = {"a.md": "# A\n\nSee [b](sub/b.txt), [folder](sub) and [gone](gone.md).\n", "sub/b.txt": "b\n", "data.json": '{"x": 1}\n'}

    def test_typing_saving_and_closing(self):
        self.app.open(self.dir / "data.json")
        self.assertTrue(self.app.js("return !!$('#json-view').offsetParent"))
        self.app.open(self.dir / "a.md")
        self.app.js("M.cm.setCursor(1, 0); M.cm.focus()")
        self.app.keys("Hello", "Enter", "- item", "Enter", "next")
        self.assertEqual(self.app.js("return [M.cm.getLine(1), M.cm.getLine(2), M.cm.getLine(3)]"), ["Hello", "- item", "- next"])
        self.app.wait("return $('.tab.dirty') && $('#preview li')?.textContent === 'item'")
        self.app.save()
        self.assertIn("Hello\n- item\n- next", (self.dir / "a.md").read_text())
        tabs = self.app.js("return M.state.tabs.length")
        self.app.keys("Ctrl+W")
        self.app.wait("return M.state.tabs.length === args[0]", tabs - 1)

    def test_links_open_text_files_and_folders(self):
        link = "$$('#preview a').find((a) => a.textContent === args[0]).click()"
        self.app.open(self.dir / "a.md")
        self.app.js(link, "gone")
        self.app.wait("return $('#status-msg').textContent.includes(\"doesn't exist\")")
        self.app.js(link, "folder")
        self.app.wait("return $('.tree-row.selected')?.dataset.path.endsWith('/sub')")
        self.app.js(link, "b")
        self.app.wait("return M.state.file.path.endsWith('sub/b.txt')")

    def test_a_file_changed_elsewhere_is_reloaded(self):
        self.app.open(self.dir / "sub/b.txt")
        (self.dir / "sub/b.txt").write_bytes(b"changed\r\n")
        self.app.wait("return M.cm.getValue() === 'changed\\n' && $('#status-eol').textContent === 'CRLF'")
        self.assertFalse(self.app.js("return !!$('.tab.dirty')"))

    def test_renaming_changes_the_format(self):
        file = self.dir / "code.txt"
        file.write_text("let a\n")
        self.app.open(file)
        self.app.wait("return $$('.tree-row').some((r) => r.dataset.path === args[0])", str(file))
        self.app.js("M.setSideView('files'); $('#tree').focus()")
        self.app.js("$('#tree').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }))")
        self.app.wait("return $('#modal-title').offsetParent")
        self.app.js("$('#modal-fields input').value = 'code.js'")
        self.app.click("#modal-ok")
        self.app.wait("return $('#status-format').textContent === 'JavaScript' && $('.cm-keyword')?.textContent === 'let'")
