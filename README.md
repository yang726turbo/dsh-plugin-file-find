# dsh-plugin-file-find

DSH plugin (DeepSeek Harness) — **find text inside the open file** in the right
Sidebar's document preview: press `Cmd/Ctrl+F` with the preview focused, and a
find box appears at the preview content's top-right.

## What it does

- `Cmd/Ctrl+F` inside the right Sidebar opens the find box for the previewed
  file; elsewhere the browser's own find keeps working.
- The preview header gains a small magnifier button that opens the same box.
- Opening the box always puts the caret in its field; closing it (Esc, the
  close button, or switching preview) forgets the last query and the two
  toggles, so the next search starts clean.
- **Aa** toggles match case, **ab** toggles whole-word matching.
- Every hit is highlighted; the current hit is emphasised and scrolled into
  view; `Enter` / `Shift+Enter` step forward and backward; the counter shows
  `current/total`; `Esc` closes.

## How it searches

The box searches the text the preview has **already rendered** — it walks the
preview's text nodes, groups them per block/line, matches a fixed literal, and
paints the hits with the CSS Custom Highlight API (`::highlight()`), so the
preview's markup is never modified. It reads no other file and makes no network
calls. Because paging streams text in, the box re-runs the search as the
preview renders more (debounced).

## Limits

- Only rendered text is searchable; content not yet paged in is not.
- A match cannot span two blocks/lines.
- Syntax-highlighted tokens are matched within their line, which is the normal
  case; the line-number gutter is skipped.

## Install

```text
Plugins → Add plugin → https://github.com/yang726turbo/dsh-plugin-file-find.git
```

(or `dsh-plugin-file-find@<version>` once published to npm.)
