# Diagrams

Any fenced block tagged `mermaid` is rendered as a diagram.

## Sequence

```mermaid
sequenceDiagram
    participant U as User
    participant E as Editor
    participant P as Preview
    U->>E: types markdown
    E->>P: debounced render
    P-->>U: live HTML
```

## Gantt

```mermaid
gantt
    title MVP
    dateFormat YYYY-MM-DD
    section Core
    Backend commands :done, a1, 2026-12-01, 3d
    Three-panel UI   :active, a2, after a1, 4d
    section Later
    Export to PDF    :a3, after a2, 3d
```

## Class diagram

```mermaid
classDiagram
    class Project { +path: String +name: String }
    class Document { +path: String +content: String +save() }
    Project "1" --> "*" Document
```

## Pie

```mermaid
pie title Time spent
    "Writing" : 60
    "Editing" : 30
    "Formatting" : 10
```

## Broken diagram (shows an error instead of crashing)

```mermaid
flowchart LR
    A -->
```
