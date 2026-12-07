/**
 * Client half of the file-find bundle.
 *
 * Registers a `Cmd/Ctrl+F` command that, while focus is inside the right
 * Sidebar's document preview, opens a floating find box at the preview's
 * top-right. The box searches the text the preview has rendered (no file
 * reads), supports match-case and whole-word options, highlights every hit
 * with the CSS Custom Highlight API, and steps through them with Enter.
 *
 * Three registrations: the shortcut, a toggle button in the preview header
 * (`sidebar.right.tab.document.actions`), and the floating box itself
 * (`shell.overlay`).
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-file-find',
  factory(require) {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    /** This package's copy namespace. */
    const NS = 'fileFind'

    /** Simplified Chinese dictionary and key-set source of truth. */
    const zh = {
      'find.button': '在文件中查找',
      'find.placeholder': '在文件中查找',
      'find.matchCase': '区分大小写',
      'find.matchWord': '全词匹配',
      'find.prev': '上一个匹配',
      'find.next': '下一个匹配',
      'find.close': '关闭查找',
      'find.empty': '无匹配',
      'find.unavailable': '这里没有可搜索的文件内容',
    }

    /** English dictionary, checked against the Chinese key set. */
    const en = {
      'find.button': 'Find in file',
      'find.placeholder': 'Find in file',
      'find.matchCase': 'Match case',
      'find.matchWord': 'Match whole word',
      'find.prev': 'Previous match',
      'find.next': 'Next match',
      'find.close': 'Close find',
      'find.empty': 'No matches',
      'find.unavailable': 'There is no searchable file content here',
    }

    // ----- The open request, shared by the command, the button, and the box -----

    /** One floating find box's attention request: the pane it anchors to and a refocus counter. */
    function createFindStore() {
      let state = { open: false, anchor: null, sequence: 0 }
      const listeners = new Set()
      const emit = () => { for (const listener of listeners) listener() }
      return {
        getSnapshot: () => state,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        /** Open (or re-focus) the box for one docked or floating pane. */
        open: (anchor) => { state = { open: true, anchor, sequence: state.sequence + 1 }; emit() },
        /** Re-focus the open box's field. */
        focus: () => { state = { ...state, sequence: state.sequence + 1 }; emit() },
        /** Close the box; the box clears its highlights as it unmounts. */
        close: () => { state = { open: false, anchor: null, sequence: state.sequence + 1 }; emit() },
      }
    }

    const store = createFindStore()

    // ----- Searching the rendered preview text -----

    /** Elements whose text is never part of the previewed content. */
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT'])

    /** The nearest block element that groups one line or paragraph of text. */
    const BLOCK_SELECTOR = 'div,li,p,pre,tr,h1,h2,h3,h4,h5,h6,td,th,section,article'

    /** The code renderer's line-number gutter, matched loosely because CSS module names are hashed. */
    const GUTTER_SELECTOR = '[class*="lineNumber" i],[class*="linenumber" i],[class*="lineNo" i],[class*="gutter" i]'

    /**
     * Group the rendered text into blocks: each block's text is the concatenated
     * text nodes under one nearest block element, with the source nodes and
     * their offsets retained so a match can be turned back into a DOM Range.
     * @param root - the renderer body to walk.
     * @returns one record per block, in document order.
     */
    function collectBlocks(root) {
      const blocks = []
      const byElement = new Map()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const element = node.parentElement
          if (element === null) return NodeFilter.FILTER_REJECT
          if (SKIP_TAGS.has(element.tagName)) return NodeFilter.FILTER_REJECT
          if (element.closest(GUTTER_SELECTOR) !== null) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      })
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const element = node.parentElement.closest(BLOCK_SELECTOR) ?? root
        let block = byElement.get(element)
        if (block === undefined) {
          block = { element, text: '', nodes: [] }
          byElement.set(element, block)
          blocks.push(block)
        }
        const start = block.text.length
        block.text += node.data
        block.nodes.push({ node, start, end: start + node.data.length })
      }
      return blocks
    }

    /**
     * The DOM Range for one match inside a block, from the first node covering
     * its start to the last node covering its end.
     * @param block - the block the match was found in.
     * @param start - match start offset in the block text.
     * @param end - match end offset in the block text.
     * @returns the range, or null when the offsets do not fall inside the recorded nodes.
     */
    function rangeIn(block, start, end) {
      let first
      let last
      for (const node of block.nodes) {
        if (first === undefined && start >= node.start && start < node.end) first = node
        if (end > node.start && end <= node.end) last = node
      }
      if (first === undefined || last === undefined) return null
      const range = document.createRange()
      range.setStart(first.node, start - first.start)
      range.setEnd(last.node, end - last.start)
      return range
    }

    /**
     * Every match of one query across the rendered blocks.
     * @param blocks - the block records to scan.
     * @param query - the trimmed query; a fixed literal.
     * @param matchCase - whether case matters.
     * @param matchWord - whether the query must stand as a word.
     * @returns the matches as DOM Ranges, in document order.
     */
    /** A hard cap on highlighted hits, so one letter in a huge file cannot flood the page. */
    const MAX_MATCHES = 4000

    function findRanges(blocks, query, matchCase, matchWord) {
      const needle = query.trim()
      if (needle === '') return []
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const body = matchWord ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])` : escaped
      const pattern = new RegExp(body, matchCase ? 'gu' : 'giu')
      const ranges = []
      for (const block of blocks) {
        for (const match of block.text.matchAll(pattern)) {
          if (match[0] === '') continue
          const range = rangeIn(block, match.index, match.index + match[0].length)
          if (range !== null) ranges.push(range)
          if (ranges.length >= MAX_MATCHES) return ranges
        }
      }
      return ranges
    }

    /** Names of the two highlight registries: every hit, and the current one. */
    const FIND_ALL = 'dsh-file-find'
    const FIND_CURRENT = 'dsh-file-find-current'

    /** The pane's rendered document content, or null outside a document preview. */
    const contentOf = (pane) => pane.querySelector('[data-textpreview-content]')

    /** The renderer body the preview shows, or null while it has none. */
    const bodyOf = (content) => (content === null ? null : content.firstElementChild)

    /**
     * Resolve one event element to what the command should act on.
     * @param element - the focused element, or the element under the last pointer.
     * @returns the find box (null, so the caller refocuses it), the preview pane it sits in, or undefined when the element is not in the right Sidebar.
     */
    function paneTarget(element) {
      if (element === null) return undefined
      if (element.closest('[data-file-find]') !== null) return null
      const sidebar = element.closest('[data-sidebar-right-session]')
      if (sidebar === null) return undefined
      const pane = element.closest('[data-dockkit-pane], [data-dockkit-float]')
      return pane === null ? undefined : pane
    }

    /** The last pointer press, used when keyboard focus never entered the preview. */
    let lastPointer = null

    // ----- Glyphs and shared styles -----

    /** The magnifier the button, the box, and the shortcut use. */
    function FindGlyph({ size = 14 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false',
      }, h('path', {
        d: 'M10.35 10.35L14 14M11.5 7A4.5 4.5 0 1 1 2.5 7a4.5 4.5 0 0 1 9 0Z',
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round',
      }))
    }

    /**
     * The find field: focuses itself the moment it mounts, so opening the box
     * always lands the caret in the field regardless of how the box was opened.
     * On unmount it hands focus back to the preview pane so Escape leaves the
     * keyboard where the reader was.
     */
    function AutoFocusInput({ value, placeholder, 'aria-label': ariaLabel, onChange, onKeyDown, returnFocusTo }) {
      const ref = useRef(null)
      useEffect(() => {
        const element = ref.current
        if (element === null) return undefined
        element.focus()
        element.select()
        return () => {
          // Only move focus if it is still inside the box being torn down.
          const active = document.activeElement
          if (active !== null && active.closest('[data-file-find]') !== null && returnFocusTo?.isConnected) {
            returnFocusTo.focus()
          }
        }
      }, [])
      return h('input', {
        ref, type: 'search', className: 'ffx-input', value,
        placeholder, 'aria-label': ariaLabel, spellCheck: false, autoComplete: 'off',
        onChange, onKeyDown,
      })
    }

    /** One small control inside the box. */
    function BoxButton({ label, onClick, pressed, children }) {
      return h('button', {
        type: 'button', className: 'ffx-tool', 'aria-label': label, title: label, onClick,
        ...(pressed === undefined ? {} : { 'aria-pressed': pressed }),
      }, children)
    }

    /** Every style this plugin adds; the box and the header button each mount it while drawn. */
    const CSS_TEXT = [
      '.ffx-card{position:fixed;z-index:2147483000;display:flex;gap:4px;align-items:center;box-sizing:border-box;width:330px;padding:4px;color:var(--dsw-alias-label-primary);font-size:12px;background:var(--dsw-alias-bg-overlay);border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);box-shadow:var(--dsw-elevation-prominent)}',
      '.ffx-field{display:flex;flex:1 1 auto;gap:2px;align-items:center;box-sizing:border-box;min-width:0;height:28px;padding:0 4px;background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md)}',
      '.ffx-field:focus-within{border-color:var(--dsw-alias-state-business-primary)}',
      '.ffx-input{flex:1 1 auto;min-width:0;padding:0 4px;color:var(--dsw-alias-label-primary);font:inherit;background:transparent;border:0;outline:none}',
      '.ffx-input::placeholder{color:var(--dsw-alias-label-dimmed)}',
      '.ffx-count{flex:none;padding:0 4px;color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap}',
      '.ffx-tool{flex:none;display:flex;align-items:center;justify-content:center;min-width:24px;height:24px;padding:0 3px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:600;background:transparent;border:0;border-radius:var(--dsw-radius-md);cursor:pointer}',
      '@media(hover:hover){.ffx-tool:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
      '.ffx-tool[aria-pressed="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.ffx-tool svg{width:14px;height:14px}',
      '::highlight(dsh-file-find){background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,transparent);color:inherit}',
      '::highlight(dsh-file-find-current){background-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-bg-base)}',
    ].join('\n')

    // ----- The floating find box -----

    /**
     * The find box: a fixed card at the preview content's top-right.
     *
     * The query is view state; the matches are DOM Ranges recomputed from the
     * rendered text whenever the query, an option, or the rendered content
     * changes. All hits are registered in one CSS highlight and the current
     * one in another, so no preview markup is touched.
     * @returns the box, or nothing while closed.
     */
    function FindWidget({ t }) {
      const { open, anchor, sequence } = useSyncExternalStore(store.subscribe, store.getSnapshot)
      const [query, setQuery] = useState('')
      const [matchCase, setMatchCase] = useState(false)
      const [matchWord, setMatchWord] = useState(false)
      const [ranges, setRanges] = useState([])
      const [current, setCurrent] = useState(0)
      const [position, setPosition] = useState(null)
      const [contentVersion, setContentVersion] = useState(0)

      // A closed box forgets the last search: the next open starts with an empty field,
      // no stale highlights, and the toggles reset.
      useEffect(() => {
        if (open) return
        setQuery('')
        setMatchCase(false)
        setMatchWord(false)
        setRanges([])
        setCurrent(0)
      }, [open])

      // Re-select the field when the command or the header button fires while the
      // box is already open; the first open is covered by the field's own mount focus.
      useEffect(() => {
        if (!open) return undefined
        const element = document.activeElement
        if (element !== null && element.classList.contains('ffx-input')) element.select()
      }, [sequence])

      // Place the box at the preview content's top-right, and follow the frame's width.
      useEffect(() => {
        if (!open || anchor === null) { setPosition(null); return undefined }
        const measure = () => {
          if (!anchor.isConnected) { store.close(); return }
          const content = contentOf(anchor) ?? anchor
          const rect = content.getBoundingClientRect()
          setPosition({
            top: Math.round(rect.top + 8),
            right: Math.round(window.innerWidth - rect.right + 10),
          })
        }
        measure()
        window.addEventListener('resize', measure)
        return () => { window.removeEventListener('resize', measure) }
      }, [open, anchor, sequence])

      // Re-search when the preview renders more text (paging, markdown, streaming).
      useEffect(() => {
        if (!open || anchor === null) return undefined
        const content = contentOf(anchor)
        if (content === null) return undefined
        let timer
        const observer = new MutationObserver(() => {
          clearTimeout(timer)
          timer = setTimeout(() => { setContentVersion((value) => value + 1) }, 300)
        })
        observer.observe(content, { childList: true, subtree: true, characterData: true })
        return () => { observer.disconnect(); clearTimeout(timer) }
      }, [open, anchor, sequence])

      // Recompute the matches for the current query and options.
      useEffect(() => {
        if (!open) return undefined
        const timer = setTimeout(() => {
          const content = anchor === null ? null : contentOf(anchor)
          const body = bodyOf(content)
          if (body === null) { setRanges([]); setCurrent(0); return }
          const found = findRanges(collectBlocks(body), query, matchCase, matchWord)
          setRanges(found)
          setCurrent(0)
        }, 120)
        return () => { clearTimeout(timer) }
      }, [open, anchor, sequence, query, matchCase, matchWord, contentVersion])

      // Publish the highlights while the box is open.
      useEffect(() => {
        const supported = typeof CSS !== 'undefined' && CSS.highlights !== undefined
        if (!supported) return undefined
        if (!open || ranges.length === 0) {
          CSS.highlights.delete(FIND_ALL)
          CSS.highlights.delete(FIND_CURRENT)
          return undefined
        }
        CSS.highlights.set(FIND_ALL, new Highlight(...ranges))
        CSS.highlights.set(FIND_CURRENT, new Highlight(ranges[Math.min(current, ranges.length - 1)]))
        return () => {
          CSS.highlights.delete(FIND_ALL)
          CSS.highlights.delete(FIND_CURRENT)
        }
      }, [open, ranges, current])

      // Bring the current hit into view.
      useEffect(() => {
        if (!open || ranges.length === 0) return
        const range = ranges[Math.min(current, ranges.length - 1)]
        range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
      }, [open, ranges, current])

      const step = useCallback((delta) => {
        setCurrent((value) => {
          if (ranges.length === 0) return 0
          return (value + delta + ranges.length) % ranges.length
        })
      }, [ranges.length])

      // The card only mounts once positioned; focus then lands on the now-present field.
      if (!open || position === null) return null

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          store.close()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          step(event.shiftKey ? -1 : 1)
        }
      }

      const count = ranges.length === 0 ? t('find.empty') : `${String(current + 1)}/${String(ranges.length)}`

      return h('div', {
        className: 'ffx-card', 'data-file-find': '', role: 'search',
        style: { top: `${String(position.top)}px`, right: `${String(position.right)}px` },
      },
        h('style', null, CSS_TEXT),
        h('div', { className: 'ffx-field' },
          h(AutoFocusInput, {
            value: query,
            returnFocusTo: contentOf(anchor)?.firstElementChild ?? null,
            placeholder: t('find.placeholder'), 'aria-label': t('find.placeholder'),
            onChange: (event) => { setQuery(event.target.value) },
            onKeyDown,
          }),
          h(BoxButton, { label: t('find.matchCase'), pressed: matchCase, onClick: () => { setMatchCase((value) => !value) } }, 'Aa'),
          h(BoxButton, { label: t('find.matchWord'), pressed: matchWord, onClick: () => { setMatchWord((value) => !value) } }, 'ab'),
        ),
        h('span', { className: 'ffx-count', 'aria-live': 'polite' }, count),
        h(BoxButton, { label: t('find.prev'), onClick: () => { step(-1) } }, h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, h('path', { d: 'm4 10 4-4 4 4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))),
        h(BoxButton, { label: t('find.next'), onClick: () => { step(1) } }, h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, h('path', { d: 'm4 6 4 4 4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))),
        h(BoxButton, { label: t('find.close'), onClick: () => { store.close() } }, h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, h('path', { d: 'm4 4 8 8M12 4l-8 8', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }))),
      )
    }

    // ----- The preview header's toggle -----

    /**
     * The header button that opens (or re-focuses) the find box for its pane.
     * @returns a small toolbar button.
     */
    function FindButton({ t }) {
      const ref = useRef(null)
      return h('button', {
        ref, type: 'button', className: 'ffx-tool',
        'aria-label': t('find.button'), title: `${t('find.button')} (⌘F)`,
        onClick: () => {
          const pane = ref.current?.closest('[data-dockkit-pane], [data-dockkit-float]')
          if (pane !== null && pane !== undefined) store.open(pane)
        },
      },
        h('style', null, CSS_TEXT),
        h(FindGlyph, { size: 14 }),
      )
    }

    // ----- Registration -----

    /** Required browser services: copy, the shortcut registry, and the slot registry. */
    return {
      inject: ['locale', 'shortcuts', 'slots'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'file-find: dictionaries')
        ctx.effect(() => {
          const remember = (event) => { lastPointer = { x: event.clientX, y: event.clientY } }
          document.addEventListener('pointerdown', remember, true)
          return () => { document.removeEventListener('pointerdown', remember, true) }
        }, 'file-find: pointer tracking')
        ctx.effect(() => ctx.shortcuts.register({
          id: 'file.find',
          label: () => t('find.button'),
          aliases: ['find in file', 'file find'],
          // Desktop only: the Web profile refuses primary-only F because the browser owns it.
          defaults: {
            'desktop:macos': { code: 'KeyF', modifiers: ['primary'] },
            'desktop:windows': { code: 'KeyF', modifiers: ['primary'] },
            'desktop:linux': { code: 'KeyF', modifiers: ['primary'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: ({ target }) => {
            // The keyboard target is the focused element; clicking non-focusable preview
            // text leaves focus on the body, so the last pointer position stands in.
            const fromTarget = target === null ? null : paneTarget(target)
            const fromPointer = fromTarget === null && lastPointer !== null
              ? paneTarget(document.elementFromPoint(lastPointer.x, lastPointer.y))
              : null
            const pane = fromTarget ?? fromPointer
            if (pane === undefined) return { status: 'pass' }
            if (pane === null) return { status: 'handled', run: () => { store.focus() } }
            if (contentOf(pane) === null) return { status: 'blocked', reason: t('find.unavailable') }
            return { status: 'handled', run: () => { store.open(pane) } }
          },
        }), 'file-find: shortcut')
        ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
          name: 'sidebar.right.tab.document.actions', id: 'file-find', locale: NS,
        }, FindButton)), 'file-find: header button')
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'file-find', locale: NS,
        }, FindWidget)), 'file-find: find box')
      },
    }
  },
})
