from marvite import ROOT, MarviteTest


class About(MarviteTest):
    files = {"a.md": "x\n"}

    def test_version_license_and_notices(self):
        self.app.open(self.dir / "a.md")
        self.app.click("#project-btn")
        self.app.js("$$('.menu-item').find((m) => m.textContent === 'About Marvite').click()")
        self.app.wait("return $('#about').open")
        text = self.app.js("return $('#about').textContent")
        self.assertIn("Version 0.", text)
        self.assertIn((ROOT / "COPYRIGHT").read_text().splitlines()[1], text)
        shown = "return $('#about pre').textContent"
        self.app.click("#about [data-text=license]")
        self.app.wait(shown + ".length > 1000")
        self.assertIn("GNU GENERAL PUBLIC LICENSE", self.app.js(shown))
        self.app.click("#about [data-text=notices]")
        self.app.wait(shown + ".length > 100000")
        for name in ["mermaid 11", "KaTeX", "spellbook ", "tauri 2"]:
            self.assertIn(name, self.app.js(shown))
        # The app's own shortcuts wait until the window is closed.
        self.app.keys("Ctrl+W")
        self.assertEqual(self.app.js("return M.state.tabs.length"), 1)
        self.app.keys("Escape")
        self.app.wait("return !$('#about').open")
