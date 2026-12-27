import re

from marvite import MarviteTest
from test_writing import PNG

DOC = """# Trip <notes>

See **this** and $e^{i\\pi}$.

- [x] pack

```js
const a = 1;
```

![near](<my pics/a b.png>) ![gone](missing.png) ![far](https://example.invalid/x.png)

## Plan

```mermaid
flowchart LR
  A --> B
```
"""


class Export(MarviteTest):
    files = {
        "docs/trip.md": DOC,
        "docs/my pics/a b.png": PNG,
        "page.html": '<!doctype html><link rel="stylesheet" href="s.css"><h1>Hi</h1><script>document.body.textContent = "ran"</script>',
        "s.css": "h1 { color: green }",
        "code.py": "a = 1\n",
    }

    def export(self, file, kind):
        out = self.home / f"out.{kind}"
        self.app.open(self.dir / file)
        self.app.js("await M.exportTo(args[0], args[1])", kind, str(out))
        self.assertEqual(list(self.home.glob("*.marvite-tmp")), [])
        return out.read_bytes()

    def test_html_is_one_complete_file(self):
        self.app.open(self.dir / "docs/trip.md")
        self.app.js("$('#theme-btn').click()")
        self.app.js("M.cm.replaceRange('unsaved words\\n\\n', { line: 2, ch: 0 })")
        html = self.export("docs/trip.md", "html").decode()
        self.app.js("$('#theme-btn').click()")
        self.assertIn("<title>Trip</title>", html)
        self.assertIn("unsaved words", html)
        self.assertIn("<strong>this</strong>", html)
        self.assertIn('<svg id="mmd-', html)
        self.assertIn("hljs-keyword", html)
        self.assertEqual(html.count("data:font/woff2;base64,"), 20)
        links = re.findall(r'<img src="([^"]{0,30})', html)
        self.assertTrue(links[0].startswith("data:image/png;base64,"), links)
        self.assertEqual(links[1:], ["missing.png", "https://example.invalid/x.png"])
        # Light colors, although the app was dark, and nothing that points back into the app.
        self.assertIn("--bg: #ffffff", html)
        for unwanted in ["--bg: #1f2125", "<script", "<link", "asset:", "url(fonts", "data-line"]:
            self.assertNotIn(unwanted, html)
        self.assertIn("missing.png", self.app.status())

    def test_the_live_preview_keeps_its_own_diagrams(self):
        self.app.open(self.dir / "docs/trip.md")
        self.app.wait("return $('#preview .mermaid-block[data-rendered] svg')")
        before = self.app.js("return $('#preview .mermaid-block').innerHTML")
        self.export("docs/trip.md", "html")
        self.assertEqual(self.app.js("return $('#preview .mermaid-block').innerHTML"), before)

    def test_pdf_from_markdown_and_html(self):
        for file in ["docs/trip.md", "page.html"]:
            with self.subTest(file):
                pdf = self.export(file, "pdf")
                self.assertTrue(pdf.startswith(b"%PDF-"))
                self.assertGreater(len(pdf), 3000)
                self.assertIn("Exported to", self.app.status())

    def test_a_failed_export_says_so(self):
        self.app.open(self.dir / "docs/trip.md")
        for kind in ["html", "pdf"]:
            with self.subTest(kind), self.assertRaises(AssertionError):
                self.app.js("await M.exportTo(args[0], args[1])", kind, str(self.home / "no-such-folder" / "x"))

    def test_the_button_offers_what_the_file_can_become(self):
        for file, want in [("docs/trip.md", ["Export to HTML…", "Export to PDF…"]), ("page.html", ["Export to PDF…"]), ("code.py", None)]:
            with self.subTest(file):
                self.app.open(self.dir / file)
                self.assertEqual(self.app.js("return !$('#export-btn').classList.contains('hidden')"), want is not None)
                if want:
                    self.app.click("#export-btn")
                    self.assertEqual(self.app.js("return $$('.menu-item').map((m) => m.textContent)"), want)
                    self.app.keys("Escape")
