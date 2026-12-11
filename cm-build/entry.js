import { EditorView, keymap, placeholder, drawSelection, Decoration, ViewPlugin, WidgetType } from "@codemirror/view";
import { EditorState, EditorSelection } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";

const THEME_KEY = "qute-notepad-color-theme";
const INVERT_KEY = "qute-notepad-invert-lower";

// "body" is the general paragraph-text color — darker/more muted than the
// bright "ink" accent (headings, bold, bullets) so normal text doesn't
// compete with it for attention.
const THEMES = [
  { id: "amber", label: "AMBER", bg: "#0a0500", ink: "#ffb300", body: "#c9a66b", muted: "#5a3d14" },
  { id: "green", label: "GREEN", bg: "#000500", ink: "#00ff41", body: "#5fbf78", muted: "#1f4d29" },
  { id: "cyan", label: "CYAN", bg: "#030006", ink: "#00fff2", body: "#59c2c2", muted: "#0a4d49" },
  { id: "pink", label: "PINK", bg: "#0a0006", ink: "#ff2bd6", body: "#d666c2", muted: "#4d0a3f" },
  { id: "paper", label: "PAPER", bg: "#f3efe2", ink: "#0a6d63", body: "#1a1a1a", muted: "#b9b09a" },
];

const screenEl = document.getElementById("screen");
const themeBtn = document.getElementById("themeBtn");
const invertBtn = document.getElementById("invertBtn");
const clockEl = document.getElementById("clock");
const wordCountEl = document.getElementById("wordCount");
const saveStatusEl = document.getElementById("saveStatus");
const host = document.getElementById("editorHost");
const tabsEl = document.getElementById("tabs");

// ---- Color themes ------------------------------------------------------
let themeIndex = 0;

function applyTheme(theme) {
  screenEl.style.setProperty("--bg", theme.bg);
  screenEl.style.setProperty("--ink", theme.ink);
  screenEl.style.setProperty("--body-color", theme.body);
  screenEl.style.setProperty("--muted", theme.muted);
  themeBtn.textContent = theme.label;
}

function loadTheme() {
  try {
    const idx = THEMES.findIndex((t) => t.id === localStorage.getItem(THEME_KEY));
    if (idx >= 0) themeIndex = idx;
  } catch { /* ignore */ }
  applyTheme(THEMES[themeIndex]);
}

themeBtn.addEventListener("click", () => {
  themeIndex = (themeIndex + 1) % THEMES.length;
  applyTheme(THEMES[themeIndex]);
  try { localStorage.setItem(THEME_KEY, THEMES[themeIndex].id); } catch { /* ignore */ }
});

// ---- Lower-half invert --------------------------------------------------
// Visual only (see .invert-overlay / backdrop-filter in the CSS) — flips
// background/text/caret color for the bottom half of the screen, purely by
// inverting whatever's already painted there. Nothing here needs to know
// about the current theme or re-render anything.
function setInvert(on) {
  screenEl.classList.toggle("invert-active", on);
  invertBtn.classList.toggle("active", on);
  invertBtn.setAttribute("aria-pressed", on ? "true" : "false");
}

function loadInvert() {
  let on = false;
  try { on = localStorage.getItem(INVERT_KEY) === "1"; } catch { /* ignore */ }
  setInvert(on);
}

invertBtn.addEventListener("click", () => {
  const on = !screenEl.classList.contains("invert-active");
  setInvert(on);
  try { localStorage.setItem(INVERT_KEY, on ? "1" : "0"); } catch { /* ignore */ }
});

// ---- Live-preview widgets ---------------------------------------------
class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-bullet";
    s.textContent = "•";
    return s;
  }
}

class CheckWidget extends WidgetType {
  constructor(checked, pos) {
    super();
    this.checked = checked;
    this.pos = pos; // index of the single char inside [ ]
  }
  eq(other) { return other.checked === this.checked && other.pos === this.pos; }
  toDOM(view) {
    const s = document.createElement("span");
    s.className = "cm-check";
    s.textContent = this.checked ? "[x]" : "[ ]";
    const pos = this.pos;
    const next = this.checked ? " " : "x";
    s.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: pos, to: pos + 1, insert: next } });
    });
    return s;
  }
  ignoreEvent() { return true; }
}

// ---- Live-preview decorations ------------------------------------------
// Lines the caret touches show raw markdown. All other lines hide markers
// and show styled text. Works on the whole document, so lists, numbering
// and checklists see each other.
const hide = Decoration.replace({});

function inlineRule(re, markLen, cls, text, base, active, out) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    const start = base + m.index;
    const end = start + m[0].length;
    out.push(Decoration.mark({ class: cls }).range(start + markLen, end - markLen));
    if (!active) {
      out.push(hide.range(start, start + markLen));
      out.push(hide.range(end - markLen, end));
    }
  }
}

function decorateLine(line, active, out) {
  const text = line.text;
  const base = line.from;
  let m;

  if ((m = /^(#{1,6})\s+/.exec(text))) {
    out.push(Decoration.line({ class: "cm-h" + Math.min(m[1].length, 3) }).range(base));
    if (!active) out.push(hide.range(base, base + m[0].length));
  } else if ((m = /^(\s*)>\s?/.exec(text))) {
    out.push(Decoration.line({ class: "cm-quote" }).range(base));
    if (!active) out.push(hide.range(base, base + m[0].length));
  } else if ((m = /^(\s*)([-*+])\s+\[([ xX])\]\s/.exec(text))) {
    const checked = m[3] !== " ";
    if (checked) out.push(Decoration.line({ class: "cm-task-done" }).range(base));
    if (!active) {
      const bracket = base + m[0].indexOf("[");
      out.push(
        Decoration.replace({ widget: new CheckWidget(checked, bracket + 1) })
          .range(base + m[1].length, base + m[0].length)
      );
    }
  } else if ((m = /^(\s*)([-*+])\s/.exec(text))) {
    const s = base + m[1].length;
    if (!active) out.push(Decoration.replace({ widget: new BulletWidget() }).range(s, s + 1));
    else out.push(Decoration.mark({ class: "cm-bullet" }).range(s, s + 1));
  } else if ((m = /^(\s*)(\d+[.)])\s/.exec(text))) {
    const s = base + m[1].length;
    out.push(Decoration.mark({ class: "cm-ol" }).range(s, s + m[2].length));
  }

  inlineRule(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, 2, "cm-bold", text, base, active, out);
  inlineRule(/~~(?=\S)(.+?)(?<=\S)~~/g, 2, "cm-strike", text, base, active, out);
  inlineRule(/`([^`]+)`/g, 1, "cm-code", text, base, active, out);
  inlineRule(/(?<![*\w])\*(?=\S)([^*]+?)(?<=\S)\*(?![*\w])/g, 1, "cm-italic", text, base, active, out);
  inlineRule(/(?<![\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/g, 1, "cm-italic", text, base, active, out);
}

function buildDecorations(view) {
  const doc = view.state.doc;
  const activeLines = new Set();
  for (const r of view.state.selection.ranges) {
    const a = doc.lineAt(r.from).number;
    const b = doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) activeLines.add(n);
  }
  const out = [];
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      decorateLine(line, activeLines.has(line.number), out);
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}

const livePreview = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildDecorations(view);
    }
    update(u) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations || Decoration.none),
  }
);

// ---- Formatting shortcuts (bold/italic/strikethrough) -------------------
// Wraps the selection in a markdown marker, toggling it off again if the
// selection (or the text right around a plain cursor) is already wrapped —
// same back-and-forth you'd expect from any rich-text editor's Ctrl+B, just
// operating on the raw markdown instead of real formatting state.
function toggleMarker(marker) {
  const len = marker.length;
  return (view) => {
    const changes = view.state.changeByRange((range) => {
      const { from, to } = range;
      if (from === to) {
        const before = view.state.sliceDoc(Math.max(0, from - len), from);
        const after = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + len));
        if (before === marker && after === marker) {
          return {
            changes: [{ from: from - len, to: from }, { from: to, to: to + len }],
            range: EditorSelection.cursor(from - len),
          };
        }
        return {
          changes: { from, insert: marker + marker },
          range: EditorSelection.cursor(from + len),
        };
      }

      const selected = view.state.sliceDoc(from, to);
      if (selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
        const inner = selected.slice(len, selected.length - len);
        return {
          changes: { from, to, insert: inner },
          range: EditorSelection.range(from, from + inner.length),
        };
      }

      const before = view.state.sliceDoc(Math.max(0, from - len), from);
      const after = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + len));
      if (before === marker && after === marker) {
        return {
          changes: [{ from: from - len, to: from }, { from: to, to: to + len }],
          range: EditorSelection.range(from - len, to - len),
        };
      }

      return {
        changes: [{ from, insert: marker }, { from: to, insert: marker }],
        range: EditorSelection.range(from + len, to + len),
      };
    });
    view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: "input" }));
    return true;
  };
}

const formattingKeymap = [
  { key: "Mod-b", run: toggleMarker("**"), preventDefault: true },
  { key: "Mod-i", run: toggleMarker("*"), preventDefault: true },
  { key: "Mod-Shift-x", run: toggleMarker("~~"), preventDefault: true },
];

const editorExtensions = [
  history(),
  drawSelection(),
  EditorView.lineWrapping,
  markdown(),
  keymap.of([...formattingKeymap, ...markdownKeymap, indentWithTab, ...defaultKeymap, ...historyKeymap]),
  placeholder("Start writing... (markdown supported)"),
  livePreview,
  EditorView.updateListener.of((u) => {
    if (u.docChanged) onChange();
  }),
];

function createEditorState(text) {
  // CodeMirror normalizes "\r\n"/"\r" line breaks down to a single "\n"
  // internally, so the raw JS string length can be longer than the actual
  // document once CRLF text is loaded (old notes, pasted content) — placing
  // the cursor at that raw length then points past the end of the real
  // document and EditorState.create() throws ("Selection points outside of
  // document"), permanently, since the bad text is already what's saved.
  const normalized = text.replace(/\r\n?/g, "\n");
  return EditorState.create({
    doc: normalized,
    selection: EditorSelection.cursor(normalized.length),
    extensions: editorExtensions,
  });
}

// ---- Multi-note tabs -----------------------------------------------------
const STORAGE_KEY = "qute-amber-notepad-v3";
const LEGACY_KEYS = ["qute-amber-notepad-v2", "qute-amber-notepad-v1"];
const TAB_COUNT = 6;
const MAX_TAB_NAME = 14;

function loadLegacySource() {
  for (const key of LEGACY_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw).text || "";
    } catch { /* ignore */ }
  }
  return "";
}

function loadTabsData() {
  let saved = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch { /* ignore */ }

  const tabs = [];
  for (let i = 0; i < TAB_COUNT; i++) {
    const t = saved?.tabs?.[i];
    tabs.push({
      name: (t?.name || "NOTE " + (i + 1)).slice(0, MAX_TAB_NAME),
      // The first time this ever runs (no v3 data yet), tab 1 inherits
      // whatever single note already existed under the old v1/v2 format.
      text: typeof t?.text === "string" ? t.text : (i === 0 ? loadLegacySource() : ""),
    });
  }
  const active = Number.isInteger(saved?.active) && saved.active >= 0 && saved.active < TAB_COUNT
    ? saved.active
    : 0;
  return { active, tabs };
}

const loaded = loadTabsData();
let activeTab = loaded.active;
const tabs = loaded.tabs.map((t) => {
  try {
    return { name: t.name, state: createEditorState(t.text) };
  } catch {
    // Never let one unreadable tab's saved text take down the whole app —
    // fall back to that tab starting blank instead of a crash on load.
    return { name: t.name, state: createEditorState("") };
  }
});

let saveTimer = null;
let flashTimer = null;

function currentText() {
  return view.state.doc.toString();
}

function updateWordCount() {
  const count = currentText().trim().split(/\s+/).filter(Boolean).length;
  wordCountEl.textContent = count === 1 ? "1 word" : count + " words";
}

function flashSaved() {
  saveStatusEl.textContent = "Saved " + new Date().toLocaleTimeString(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  saveStatusEl.classList.add("flash");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => saveStatusEl.classList.remove("flash"), 600);
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      active: activeTab,
      tabs: tabs.map((t, i) => ({
        name: t.name,
        text: i === activeTab ? currentText() : t.state.doc.toString(),
      })),
      updatedAt: Date.now(),
    }));
  } catch { /* storage unavailable */ }
  flashSaved();
}

function onChange() {
  updateWordCount();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 400);
}

function renderTabs() {
  tabsEl.innerHTML = "";
  tabs.forEach((t, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab" + (i === activeTab ? " active" : "");
    btn.textContent = t.name;
    btn.title = "Double-click to rename";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", i === activeTab ? "true" : "false");
    btn.addEventListener("click", () => switchTab(i));
    btn.addEventListener("dblclick", () => startRenameTab(i, btn));
    tabsEl.appendChild(btn);
  });
}

function switchTab(i) {
  if (i === activeTab) return;
  tabs[activeTab].state = view.state; // keep that tab's undo history/selection
  activeTab = i;
  view.setState(tabs[i].state);
  renderTabs();
  updateWordCount();
  onChange(); // persists the new active index too
  view.focus();
}

// Renaming edits the tab in place rather than using window.prompt() — this
// project's kiosk/embedded browser targets don't reliably support native
// dialogs (some throw outright instead of just cancelling), and a native OS
// dialog would look out of place next to an otherwise fully custom UI.
function startRenameTab(i, btn) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = btn.className;
  input.maxLength = MAX_TAB_NAME;
  input.value = tabs[i].name;
  btn.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  function commit() {
    if (done) return;
    done = true;
    const trimmed = input.value.trim().slice(0, MAX_TAB_NAME);
    if (trimmed) tabs[i].name = trimmed;
    renderTabs();
    onChange();
  }
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); done = true; renderTabs(); }
  });
  input.addEventListener("blur", commit);
}

const view = new EditorView({ parent: host, state: tabs[activeTab].state });

// ---- Ambient shooting star ----------------------------------------------
// A fresh element each time (not one reused one), so several can be in
// flight at once. Spawns in the upper-left of the screen and streaks down
// toward the lower-right at a shallow angle.
function spawnShootingStar() {
  const width = screenEl.clientWidth;
  const height = screenEl.clientHeight;

  const wrap = document.createElement("div");
  wrap.className = "shooter-wrap";
  const angle = 18 + Math.random() * 18;
  wrap.style.left = Math.round(Math.random() * width * 0.6) + "px";
  wrap.style.top = Math.round(Math.random() * height * 0.35) + "px";
  wrap.style.transform = "rotate(" + angle.toFixed(1) + "deg)";

  const streak = document.createElement("div");
  streak.className = "streak";
  streak.style.setProperty("--dist", Math.round(700 + Math.random() * 500) + "px");
  streak.addEventListener("animationend", () => wrap.remove());

  wrap.appendChild(streak);
  screenEl.appendChild(wrap);
}

function scheduleShootingStar() {
  const delay = 9000 + Math.random() * 16000;
  setTimeout(() => {
    spawnShootingStar();
    scheduleShootingStar();
  }, delay);
}

// ---- Clock ----------------------------------------------------------------
function updateClock() {
  clockEl.textContent = new Date().toLocaleTimeString(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

loadTheme();
loadInvert();
renderTabs();
updateWordCount();
updateClock();
setInterval(updateClock, 1000);
scheduleShootingStar();
view.focus();
