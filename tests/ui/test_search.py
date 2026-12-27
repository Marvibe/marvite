import json

from marvite import MarviteTest


class Search(MarviteTest):
    files = {
        "a.md": "Needle one\nneedle two, needles\n",
        "src/app.js": "const needle = 1;\n",
        "src/util/helpers.js": "// nothing\n",
        "docs/old/note.txt": "needle\n",
        "node_modules/x/index.js": "needle\n",
        ".hidden/c.txt": "needle\n",
        "latin.php": "// caf\xe9 needle\n".encode("latin-1"),
        "blob.bin": b"needle\0\0",
        "gone.log": "x\n",
    }

    def search(self, text, **toggles):
        self.app.keys("Ctrl+Shift+F")
        self.app.js(
            """for (const b of $$('#search-view .find-opt')) if (b.classList.contains('active') !== !!args[1][b.dataset.opt]) b.click();
            const i = $('.search-input'); i.value = ''; i.focus();""",
            text,
            toggles,
        )
        self.app.js("$('.search-summary').textContent = 'waiting'")
        self.app.keys(text)
        self.app.wait("return !/waiting|Searching/.test($('.search-summary').textContent)")
        return self.results()

    def results(self):
        return self.app.js(
            """const out = {}; let f; for (const el of $$('.search-results > div')) {
            if (el.classList.contains('search-file')) out[f = el.title] = 0; else out[f]++; } return out"""
        )

    def test_find_in_file(self):
        self.app.open(self.dir / "a.md")
        self.app.js("M.cm.setCursor(0, 0)")
        self.app.keys("Ctrl+F", "needle")
        self.assertEqual(self.app.js("return $('.find-count').textContent"), "1 of 3")
        self.app.keys("Enter", "Enter")
        self.assertEqual(self.app.js("return [$('.find-count').textContent, M.cm.getCursor('from')]"), ["3 of 3", {"line": 1, "ch": 12, "sticky": None}])
        self.app.keys("F3")
        self.assertEqual(self.app.js("return $('.find-count').textContent"), "1 of 3")
        self.app.js("$('#find-bar [data-opt=wholeWord]').click()")
        self.assertEqual(self.app.js("return $('.find-count').textContent"), "1 of 2")
        self.app.js("$('#find-bar [data-opt=matchCase]').click()")
        self.assertRegex(self.app.js("return $('.find-count').textContent"), "of 1$")
        self.app.js("$('#find-bar [data-opt=matchCase]').click(); $('#find-bar [data-opt=wholeWord]').click()")
        self.app.keys("Escape")
        self.assertIsNone(self.app.js("return $('#find-bar').offsetParent"))

    def test_replace(self):
        self.app.open(self.dir / "gone.log")
        self.app.js("M.cm.setValue('a1 b2 a3 $'); M.cm.setCursor(0, 0)")
        self.app.keys("Ctrl+H", "a")
        self.app.js("$('.replace-input').focus()")
        self.app.keys("$1", "Enter")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "$11 b2 a3 $")
        self.app.js("$('#find-bar [data-opt=regex]').click(); const i = $('.find-input'); i.value = '([a-z])(\\\\d)'; i.dispatchEvent(new Event('input')); $('.replace-input').value = '$2$1'; $('#find-bar [data-act=all]').click()")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "$11 2b 3a $")
        self.app.js("M.cm.undo()")
        self.assertEqual(self.app.js("return M.cm.getValue()"), "$11 b2 a3 $")
        self.app.js("$('#find-bar [data-opt=regex]').click()")
        self.app.keys("Escape")
        self.app.js("while (M.cm.historySize().undo) M.cm.undo()")

    def test_project_search(self):
        found = self.search("needle")
        self.assertEqual(found, {"a.md": 3, "src/app.js": 1, "docs/old/note.txt": 1, ".hidden/c.txt": 1, "latin.php": 1})
        self.assertEqual(list(self.search("needle", matchCase=True, wholeWord=True).items())[0][1], 1)
        self.app.js("[...$$('.search-hit')].find((h) => h.textContent.includes('caf')).click()")
        self.app.wait("return M.state.file?.path.endsWith('latin.php') && M.cm.getSelection() === 'needle'")
        self.assertEqual(self.search("nee(d|x)le", regex=True)["a.md"], 3)
        self.search("nee(", regex=True)
        self.assertTrue(self.app.js("return $('.search-input').classList.contains('invalid')"))

    def test_unsaved_edits_and_changed_files_are_found(self):
        self.app.open(self.dir / "src/util/helpers.js")
        self.app.js("M.cm.replaceRange('unicorn', { line: 0, ch: 0 })")
        self.assertEqual(self.search("unicorn"), {"src/util/helpers.js": 1})
        self.app.js("M.cm.undo()")
        self.app.wait("return $('.search-summary').textContent === 'No matches'")
        (self.dir / "late.txt").write_text("unicorn\n")
        self.app.wait("return $('.search-file')?.title === 'late.txt'")
        (self.dir / "late.txt").unlink()

    def test_excluding_a_folder(self):
        self.app.js("M.setSideView('files')")
        row = "return $$('.tree-row').find((r) => r.dataset.path === args[0])"
        docs = str(self.dir / "docs")
        menu = """const r = $$('.tree-row').find((r) => r.dataset.path === args[0]);
            r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 100 }));
            $$('.menu-item').find((m) => m.textContent.startsWith(args[1])).click()"""
        self.app.js(menu, docs, "Exclude from search")
        self.app.wait(row + "?.classList.contains('excluded')", docs)
        settings = json.loads((self.dir / ".marvite/settings.json").read_text())
        self.assertIn("/docs", settings["exclude"])
        self.assertNotIn("docs/old/note.txt", self.search("needle"))
        self.app.js("M.setSideView('files')")
        self.app.js(menu, docs, "Include in search")
        self.app.wait("const r = $$('.tree-row').find((r) => r.dataset.path === args[0]); return r && !r.classList.contains('excluded')", docs)
        self.assertIn("docs/old/note.txt", self.search("needle"))

    def test_project_settings_list(self):
        self.app.js("M.setSideView('files'); $('#settings-btn').click()")
        self.app.wait("return $('.field-list')?.offsetParent")
        self.assertIn("node_modules", self.app.js("return $$('.field-list code').map((c) => c.textContent)"))
        self.app.js("$('.field-list button[title=\"Remove node_modules\"]').click(); $$('.field select')[1].value = 'crlf'; $('.field-list + .field-row input').focus()")
        self.app.keys("/docs/old", "Enter")
        self.app.click("#modal-ok")
        self.app.wait("return $('#status-msg').textContent === 'Project settings saved'")
        found = self.search("needle")
        self.assertIn("node_modules/x/index.js", found)
        self.assertNotIn("docs/old/note.txt", found)
        self.app.open(self.dir / "gone.log")
        self.app.js("M.cm.replaceRange('y', { line: 0, ch: 0 })")
        self.app.save()
        self.assertEqual((self.dir / "gone.log").read_bytes(), b"yx\r\n")
        (self.dir / "gone.log").write_bytes(b"x\n")
        self.app.js(
            """const s = await __TAURI__.core.invoke('get_project_settings');
            await __TAURI__.core.invoke('save_project_settings', { settings: { ...s, lineEndings: 'auto', exclude: ['.git', 'node_modules'] } });
            await M.openProject(M.state.project.path)"""
        )

    def test_go_to_file(self):
        self.app.keys("Ctrl+P")
        self.app.wait("return $$('.goto-row').length > 3")
        self.app.keys("hlpjs")
        self.app.wait("return $('.goto-row .fname')?.textContent === 'helpers.js'")
        self.app.keys("Enter")
        self.app.wait("return M.state.file?.path.endsWith('src/util/helpers.js')")
        self.assertTrue(self.app.js("return $('#goto-backdrop').classList.contains('hidden')"))
