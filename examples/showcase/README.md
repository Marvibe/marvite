# Parchment showcase

Open this folder as a project (**Ctrl+O**) to see what the preview can render.
See also [the diagrams page](diagrams.md) and [math notes](notes/math.md).

## Text

Regular paragraphs with **bold**, *italic*, ~~strikethrough~~, `inline code`, <kbd>Ctrl</kbd>+<kbd>S</kbd>
and auto-linked URLs like https://github.com/marktext/marktext.

> Blockquotes look calm and quiet.

## Tasks

- [x] Three panels: files, editor, preview
- [x] Each panel collapsible, one always visible
- [ ] Click a checkbox in the preview to toggle it in the source

## Table

| Feature        | Status | Notes                       |
| :------------- | :----: | --------------------------: |
| Tables         |   ✅   |        alignment supported  |
| Mermaid        |   ✅   |      flowcharts, sequence…  |
| KaTeX          |   ✅   | inline $e^{i\pi}+1=0$ too   |
| Syntax colours |   ✅   |            via highlight.js |

## Code

```rust
fn main() {
    let greeting = "Hello, Parchment!";
    println!("{greeting}");
}
```

## Diagram

```mermaid
flowchart LR
    A[Write markdown] --> B{Preview?}
    B -- yes --> C[Rendered HTML]
    B -- no --> D[Keep typing]
    C --> A
```

## Math

The Gaussian integral:

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$
