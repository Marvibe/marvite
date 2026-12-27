from marvite import MarviteTest

PHP = "<?php\r\n// caf\xe9\r\nfunction  hi( $a ){\r\nreturn   $a;\r\n}\r\n".encode("latin-1")
PAGE = """<!DOCTYPE html>
<html><head><title>t</title><link rel="stylesheet" href="css/site.css"><script>document.title = 'ran'; parent.scriptRan = true;</script></head>
<body><h1 id="top">Hello</h1><a id="go" href="other.php">other</a> <a id="jump" href="#end">jump</a>
<img src="dot.svg"><div style="height:3000px"></div><p id="end">end</p></body></html>
"""


class Formats(MarviteTest):
    files = {
        "a.md": "# Title\n\n- one\n",
        "legacy.php": PHP,
        "ugly.php": "<?php\nfunction  hi( $a ){\nreturn   $a;\n}\n",
        "other.php": "<?php echo 1;\n",
        "page.html": PAGE,
        "plain.htm": "<p>No scripts here</p>\n",
        "css/site.css": "@import 'more.css';\nh1 { color: rgb(1, 2, 3); }\n",
        "css/more.css": "h1 { margin: 7px; }\n",
        "dot.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>\n',
        "app.tsx": "const  a = <b>x</b>;\n",
        "main.py": "def f():\n    return 1\n",
        "mixed.txt": "a\r\nb\r\nc\n",
        "image.png": b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0",
        "data.xml": "<a><b>1</b><c/></a>\n",
        "bad.js": "function (\n",
        "x.js": "let  a = {b:1}\n",
        "x.css": "a{color:red}\n",
        "x.yml": "a:   1\n",
        "x.json": '{"a":1,"n":12345678901234567890}\n',
        "x.html": "<div><p>a</p></div>\n",
    }

    def text(self):
        return self.app.js("return M.cm.getValue()")

    def test_code_gets_the_whole_width_and_markdown_its_preview_back(self):
        self.app.open(self.dir / "main.py")
        shown = "return $$('#doc-panels > .panel').filter((p) => p.offsetParent).map((p) => p.id)"
        self.assertEqual(self.app.js(shown), ["panel-editor"])
        self.assertEqual(self.app.js("return [M.cm.getOption('indentUnit'), $('#status-format').textContent]"), [4, "Python"])
        self.assertTrue(self.app.js("return $$('.CodeMirror .cm-keyword').some((k) => k.textContent === 'def')"))
        self.app.keys("Ctrl+3")
        self.app.wait("return $('#status-msg').textContent.includes('no preview for Python')")
        self.app.open(self.dir / "a.md")
        self.assertEqual(self.app.js(shown), ["panel-editor", "panel-preview"])

    def test_every_format_has_a_working_mode(self):
        broken = self.app.js(
            """return MarviteFormats.list.filter((f) => f.mode && CodeMirror.getMode({}, f.mode).name === 'null').map((f) => f.id)"""
        )
        self.assertEqual(broken, [])

    def test_binary_files_are_refused(self):
        self.app.open(self.dir / "image.png")
        self.assertIn("binary", self.app.status())

    def test_an_old_php_file_keeps_its_encoding_and_line_endings(self):
        self.app.open(self.dir / "legacy.php")
        self.assertIn("// caf\xe9\n", self.text())
        self.assertEqual(self.app.js("return [$('#status-encoding').textContent, $('#status-eol').textContent]"), ["Windows-1252", "CRLF"])
        self.app.js("M.cm.setCursor(1, 0); M.cm.replaceSelection('// more\\n')")
        self.app.save()
        self.assertEqual((self.dir / "legacy.php").read_bytes(), PHP.replace(b"// caf", b"// more\r\n// caf"))
        # A character the encoding lacks: offers UTF-8 and writes nothing until then.
        self.app.js("M.cm.replaceSelection('\u2192')")
        self.app.keys("Ctrl+S")
        self.app.wait("return $('#modal-title').offsetParent && $('#modal-title').textContent === 'Save as UTF-8?'")
        self.assertIn(b"caf\xe9", (self.dir / "legacy.php").read_bytes())
        self.app.click("#modal-ok")
        self.app.wait("return $('#status-encoding').textContent === 'UTF-8' && !M.state.file.metaDirty")
        self.assertIn("\u2192// caf\xe9\r\n".encode(), (self.dir / "legacy.php").read_bytes())

    def test_converting_to_utf8_from_the_status_bar(self):
        file = self.dir / "conv.txt"
        file.write_bytes("Gr\xfc\xdfe aus K\xf6ln, sch\xf6ne Stra\xdfe\n".encode("latin-1"))
        self.app.open(file)
        self.app.click("#status-encoding")
        self.app.wait("return $('.menu-item')?.textContent === 'Convert to UTF-8'")
        self.app.click(".menu-item")
        self.app.wait("return $('.tab.active.dirty')")
        self.app.save()
        self.assertEqual(file.read_text("utf-8"), "Gr\xfc\xdfe aus K\xf6ln, sch\xf6ne Stra\xdfe\n")

    def test_mixed_line_endings_are_noted_and_evened_out(self):
        self.app.open(self.dir / "mixed.txt")
        self.assertIn("mixes line endings", self.app.js("return $('#status-eol').title"))
        self.app.js("M.cm.replaceRange('x', { line: 0, ch: 0 })")
        self.app.save()
        self.assertEqual((self.dir / "mixed.txt").read_bytes(), b"xa\r\nb\r\nc\r\n")

    def test_prettify(self):
        want = {
            "x.js": "let a = { b: 1 };\n",
            "x.css": "a {\n  color: red;\n}\n",
            "x.yml": "a: 1\n",
            "x.html": "<div><p>a</p></div>\n",
            "x.json": '{\n  "a": 1,\n  "n": 12345678901234567890\n}\n',
            "app.tsx": "const a = <b>x</b>;\n",
            "data.xml": "<a>\n  <b>1</b>\n  <c />\n</a>\n",
            "ugly.php": "<?php\nfunction hi($a)\n{\n    return $a;\n}\n",
        }
        for name, expected in want.items():
            with self.subTest(name):
                self.app.open(self.dir / name)
                before = self.text()
                self.app.js("$('#status-msg').textContent = ''")
                self.app.keys("Alt+Shift+F")
                self.app.wait("return /format|syntax/i.test($('#status-msg').textContent)")
                self.assertEqual(self.text(), expected, self.app.status())
                self.app.js("while (M.cm.historySize().undo) M.cm.undo()")
                self.assertEqual(self.text(), before)

    def test_prettify_leaves_broken_code_alone(self):
        self.app.open(self.dir / "bad.js")
        self.app.click("#status-prettify")
        self.app.wait("return $('#status-msg').textContent.includes('syntax error')")
        self.assertEqual(self.text(), "function (\n")

    def test_html_preview_runs_no_scripts_and_says_so(self):
        self.app.open(self.dir / "page.html")
        style = "const d = $('.hv-frame').contentDocument, h = d && d.querySelector('h1'); if (!h) return null; const s = getComputedStyle(h);"
        self.app.wait(style + "return s.color === 'rgb(1, 2, 3)' && s.marginTop === '7px'")
        self.app.wait("const i = $('.hv-frame').contentDocument.querySelector('img'); return i.complete && i.naturalWidth === 20")
        self.assertFalse(self.app.js("return !!window.scriptRan"))
        self.assertIn("Scripts are off", self.app.js("return $('.hv-notice').offsetParent && $('.hv-notice').textContent"))
        self.app.open(self.dir / "plain.htm")
        self.app.wait("return $('.hv-frame').contentDocument.body.textContent.includes('No scripts')")
        self.assertIsNone(self.app.js("return $('.hv-notice').offsetParent"))

    def test_html_preview_links(self):
        self.app.open(self.dir / "page.html")
        self.app.wait("return $('.hv-frame').contentDocument?.querySelector('#go') ? 1 : 0")
        point = """const f = $('.hv-frame').getBoundingClientRect(), r = $('.hv-frame').contentDocument.querySelector(args[0]).getBoundingClientRect();
            return [f.x + r.x + r.width / 2, f.y + r.y + r.height / 2]"""
        self.app.click_at(*self.app.js(point, "#jump"))
        self.app.wait("return $('.hv-frame').contentWindow.scrollY > 100")
        # Editing keeps the place.
        self.app.js("M.cm.replaceRange('<!-- x -->', { line: 3, ch: 0 })")
        self.app.wait("return $('.hv-frame').contentDocument?.documentElement.outerHTML.includes('<!-- x -->') && $('.hv-frame').contentWindow.scrollY > 100")
        self.app.js("$('.hv-frame').contentWindow.scrollTo(0, 0)")
        self.app.click_at(*self.app.js(point, "#go"))
        self.app.wait("return M.state.file.path.endsWith('other.php')")
