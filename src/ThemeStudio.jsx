import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { useTokenBeamSync } from "./useTokenBeamSync.js";

// --- Color utilities ---
function hexToHSL(hex) {
  let r = parseInt(hex.slice(1, 3), 16) / 255;
  let g = parseInt(hex.slice(3, 5), 16) / 255;
  let b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  let hue = Math.round(h * 360);
  hue = ((hue % 360) + 360) % 360;
  return [hue, Math.round(s * 100), Math.round(l * 100)];
}

function hslToHex(h, s, l) {
  h = normHueDeg(h);
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = ((n + h / 30) % 12 + 12) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * Math.max(0, Math.min(1, color))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

/** Hue in [0, 360) for hslToHex (handles negatives, 360, floats). */
function normHueDeg(h) {
  let x = Number(h) % 360;
  if (x < 0) x += 360;
  return x;
}

/** Hue delta from base to target for derived workbench colors (same convention as computeOffsets). */
function hueOffsetDerived(baseH, targetH) {
  return ((targetH - baseH + 540) % 360) - 180;
}

function applyOffset(baseHSL, offset) {
  return hslToHex(
    (baseHSL[0] + offset.h + 360) % 360,
    clamp(baseHSL[1] + offset.s, 0, 100),
    clamp(baseHSL[2] + offset.l, 0, 100)
  );
}

function adjustLightness(hex, amount) {
  const [h, s, l] = hexToHSL(hex);
  return hslToHex(h, s, clamp(l + amount, 0, 100));
}

/** 6-char hex + 2-char alpha for VS Code (#RRGGBBAA). */
function hexWithAlpha(hex, alphaPair) {
  const raw = (hex || "#000000").replace(/^#/, "");
  if (raw.length === 8) return `#${raw}`;
  if (raw.length === 6) return `#${raw}${alphaPair}`;
  return hex;
}

/** Defaults for list selection, activity icons, editor selection blocks, status bar (VS Code token names in comments on each key elsewhere). */
function chromeColorsFrom(sidebar, fg, accent) {
  return {
    listActiveBg: adjustLightness(sidebar, -10),
    listActiveFg: fg,
    listInactiveBg: adjustLightness(sidebar, -4),
    activityIcon: adjustLightness(fg, -12),
    activityIconInactive: adjustLightness(fg, -38),
    activityBarActive: accent,
    selectionBg: accent,
    selectionHighlight: adjustLightness(accent, 22),
    inactiveSelectBg: accent,
    statusBarFg: adjustLightness(fg, -10),
  };
}

function getContrastColor(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 0.299 + g * 0.587 + b * 0.114) > 128 ? '#000000' : '#ffffff';
}

function computeOffsets(preset) {
  const baseHSL = hexToHSL(preset.bg);
  const result = {};
  for (const key of ["sidebar", "activityBar", "fg", "accent"]) {
    const [h, s, l] = hexToHSL(preset[key]);
    result[key] = {
      h: ((h - baseHSL[0] + 540) % 360) - 180,
      s: s - baseHSL[1],
      l: l - baseHSL[2],
    };
  }
  return result;
}

// --- Storage helpers ---
const STORAGE_KEY = "theme-studio-state";

async function saveState(state) {
  try { await window.storage.set(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* silent */ }
}

async function loadState() {
  try {
    const result = await window.storage.get(STORAGE_KEY);
    return result ? JSON.parse(result.value) : null;
  } catch (e) { return null; }
}

// --- Minimal ZIP builder (no dependencies) ---
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[i] = c;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZip(files) {
  // files: Array<{ name: string, content: string }>
  const encoder = new TextEncoder();
  const entries = files.map(f => ({ name: encoder.encode(f.name), data: encoder.encode(f.content) }));

  const localHeaders = [];
  const centralHeaders = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const crc = crc32(data);
    const localHeader = new Uint8Array(30 + name.length);
    const view = new DataView(localHeader.buffer);

    // Local file header
    view.setUint32(0, 0x04034b50, true);   // signature
    view.setUint16(4, 20, true);            // version needed
    view.setUint16(6, 0, true);             // flags
    view.setUint16(8, 0, true);             // compression: stored
    view.setUint16(10, 0, true);            // mod time
    view.setUint16(12, 0, true);            // mod date
    view.setUint32(14, crc, true);          // crc32
    view.setUint32(18, data.length, true);  // compressed size
    view.setUint32(22, data.length, true);  // uncompressed size
    view.setUint16(26, name.length, true);  // filename length
    view.setUint16(28, 0, true);            // extra length
    localHeader.set(name, 30);

    localHeaders.push({ header: localHeader, data, name, crc, offset });

    // Central directory header
    const centralHeader = new Uint8Array(46 + name.length);
    const cView = new DataView(centralHeader.buffer);
    cView.setUint32(0, 0x02014b50, true);   // signature
    cView.setUint16(4, 20, true);            // version made by
    cView.setUint16(6, 20, true);            // version needed
    cView.setUint16(8, 0, true);             // flags
    cView.setUint16(10, 0, true);            // compression
    cView.setUint16(12, 0, true);            // mod time
    cView.setUint16(14, 0, true);            // mod date
    cView.setUint32(16, crc, true);          // crc32
    cView.setUint32(20, data.length, true);  // compressed size
    cView.setUint32(24, data.length, true);  // uncompressed size
    cView.setUint16(28, name.length, true);  // filename length
    cView.setUint16(30, 0, true);            // extra length
    cView.setUint16(32, 0, true);            // comment length
    cView.setUint16(34, 0, true);            // disk start
    cView.setUint16(36, 0, true);            // internal attrs
    cView.setUint32(38, 0, true);            // external attrs
    cView.setUint32(42, offset, true);       // local header offset
    centralHeader.set(name, 46);

    centralHeaders.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const ch of centralHeaders) centralDirSize += ch.length;

  // End of central directory
  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(4, 0, true);
  eView.setUint16(6, 0, true);
  eView.setUint16(8, entries.length, true);
  eView.setUint16(10, entries.length, true);
  eView.setUint32(12, centralDirSize, true);
  eView.setUint32(16, centralDirOffset, true);
  eView.setUint16(20, 0, true);

  // Combine all parts
  const totalSize = offset + centralDirSize + 22;
  const result = new Uint8Array(totalSize);
  let pos = 0;
  for (const { header, data } of localHeaders) {
    result.set(header, pos); pos += header.length;
    result.set(data, pos); pos += data.length;
  }
  for (const ch of centralHeaders) {
    result.set(ch, pos); pos += ch.length;
  }
  result.set(eocd, pos);

  return result;
}

// --- VSIX generator ---
function generateVSIX(themeName, themeJSON) {
  const slug = themeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-theme';
  const publisher = "theme-studio";
  const id = `${publisher}.${slug}`;
  const version = "1.0.0";

  const packageJSON = JSON.stringify({
    name: slug,
    displayName: themeName,
    description: `Custom VS Code color theme: ${themeName}`,
    version,
    publisher,
    engines: { vscode: "^1.60.0" },
    categories: ["Themes"],
    contributes: {
      themes: [{
        label: themeName,
        uiTheme: "vs-dark",
        path: "./themes/color-theme.json"
      }]
    }
  }, null, 2);

  const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>`;

  const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${slug}" Version="${version}" Publisher="${publisher}" />
    <DisplayName>${themeName}</DisplayName>
    <Description xml:space="preserve">Custom VS Code color theme built with Theme Studio</Description>
    <Tags>theme,color-theme</Tags>
    <Categories>Themes</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.60.0" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>`;

  const themeContent = JSON.stringify(themeJSON, null, 2);

  const zipData = buildZip([
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "extension.vsixmanifest", content: vsixManifest },
    { name: "extension/package.json", content: packageJSON },
    { name: "extension/themes/color-theme.json", content: themeContent },
  ]);

  return { blob: new Blob([zipData], { type: "application/vsix" }), filename: `${slug}.vsix` };
}

// --- Presets ---
const PRESETS = {
  "Midnight": {
    bg: "#1a1a2e", sidebar: "#16213e", activityBar: "#0f3460",
    accent: "#e94560", fg: "#e0e0e0",
    ...chromeColorsFrom("#16213e", "#e0e0e0", "#e94560"),
    lineNumber: adjustLightness("#1a1a2e", 20), lineNumberActive: "#e94560",
    comment: "#6a6a8a",
    keyword: "#c792ea", string: "#c3e88d", function: "#82aaff",
    type: "#ffcb6b", variable: "#f07178", number: "#f78c6c"
  },
  "Nord": {
    bg: "#2e3440", sidebar: "#3b4252", activityBar: "#3b4252",
    accent: "#88c0d0", fg: "#d8dee9",
    ...chromeColorsFrom("#3b4252", "#d8dee9", "#88c0d0"),
    lineNumber: adjustLightness("#2e3440", 20), lineNumberActive: "#88c0d0",
    comment: "#616e88",
    keyword: "#81a1c1", string: "#a3be8c", function: "#88c0d0",
    type: "#ebcb8b", variable: "#bf616a", number: "#b48ead"
  },
  "Monokai": {
    bg: "#272822", sidebar: "#1e1f1c", activityBar: "#1e1f1c",
    accent: "#a6e22e", fg: "#f8f8f2",
    ...chromeColorsFrom("#1e1f1c", "#f8f8f2", "#a6e22e"),
    lineNumber: adjustLightness("#272822", 20), lineNumberActive: "#a6e22e",
    comment: "#75715e",
    keyword: "#f92672", string: "#e6db74", function: "#a6e22e",
    type: "#66d9ef", variable: "#fd971f", number: "#ae81ff"
  },
  "Neutral": {
    bg: "#111111", sidebar: "#0a0a0a", activityBar: "#000000",
    accent: "#FFD95D", fg: "#F9F9F8",
    ...chromeColorsFrom("#0a0a0a", "#F9F9F8", "#FFD95D"),
    lineNumber: adjustLightness("#111111", 20), lineNumberActive: "#FFD95D",
    comment: "#666666",
    keyword: "#F9F9F8", string: "#FFD95D", function: "#ECECEC",
    type: "#FFD95D", variable: "#F9F9F8", number: "#ECECEC"
  },
};

const DEFAULT = PRESETS["Midnight"];

const SYNTAX_KEYS = [
  { key: "comment", label: "Comment" },
  { key: "keyword", label: "Keyword" },
  { key: "string", label: "String" },
  { key: "function", label: "Function" },
  { key: "type", label: "Type" },
  { key: "variable", label: "Variable" },
  { key: "number", label: "Number" },
];

const WORKBENCH_DERIVED = [
  { key: "sidebar", label: "Sidebar" },
  { key: "activityBar", label: "Activity Bar" },
  { key: "fg", label: "Foreground" },
  { key: "accent", label: "Accent" },
];

const WORKBENCH_CHROME_KEYS = [
  "listActiveBg", "listActiveFg", "listInactiveBg",
  "activityIcon", "activityIconInactive", "activityBarActive",
  "selectionBg", "selectionHighlight", "inactiveSelectBg", "statusBarFg",
];

const CHROME_KEY_LABELS = {
  listActiveBg: "Sidebar: selected row",
  listActiveFg: "Sidebar: selected label",
  listInactiveBg: "Sidebar: unfocused selection",
  activityIcon: "Activity bar icons",
  activityIconInactive: "Activity bar (dim)",
  activityBarActive: "Activity bar active border",
  selectionBg: "Editor selection",
  selectionHighlight: "Matching words / second highlight",
  inactiveSelectBg: "Editor unfocused selection",
  statusBarFg: "Status bar text",
};

const ALL_COLOR_KEYS = [
  "bg", "sidebar", "activityBar", "fg", "accent",
  "lineNumber", "lineNumberActive",
  ...WORKBENCH_CHROME_KEYS,
  "comment", "keyword", "string", "function", "type", "variable", "number",
];

/** Stored in indColors; not driven by linked base/offsets. */
const INDEPENDENT_UI_KEYS = ["lineNumber", "lineNumberActive", ...WORKBENCH_CHROME_KEYS];

function buildIndColorsFromImport(c) {
  const ch = chromeColorsFrom(c.sidebar ?? c.bg, c.fg, c.accent);
  return {
    bg: c.bg, sidebar: c.sidebar, activityBar: c.activityBar, fg: c.fg, accent: c.accent,
    ...Object.fromEntries(INDEPENDENT_UI_KEYS.map(k => [k, c[k] ?? ch[k] ?? DEFAULT[k]])),
  };
}

function supportsCmdTempPaletteDrag(key, linkedWorkbench, syntaxLinked) {
  if (syntaxLinked && SYNTAX_KEYS.some(({ key: k }) => k === key)) return true;
  if (linkedWorkbench && (key === "sidebar" || key === "activityBar" || key === "fg" || key === "accent")) return true;
  return false;
}

// --- Gradient builders ---
function hueGradient(s, l) {
  return `linear-gradient(to right, ${Array.from({ length: 13 }, (_, i) => hslToHex(i * 30, s, l)).join(", ")})`;
}
function satGradient(h, l) {
  return `linear-gradient(to right, ${[0, 25, 50, 75, 100].map(s => hslToHex(h, s, l)).join(", ")})`;
}
function lightGradient(h, s) {
  return `linear-gradient(to right, ${[0, 15, 30, 50, 70, 85, 100].map(l => hslToHex(h, s, l)).join(", ")})`;
}

// --- Parse imported JSON ---
// Accepts either a flat { bg, sidebar, ... } config or a full VS Code theme JSON
function parseImportedJSON(text) {
  const obj = JSON.parse(text);

  // Flat config: { bg, sidebar, activityBar, fg, accent, comment, keyword, ... }
  if (obj.bg && obj.fg) {
    const result = {};
    for (const key of ALL_COLOR_KEYS) {
      if (obj[key] && /^#[0-9a-fA-F]{6}$/.test(obj[key])) result[key] = obj[key].toLowerCase();
    }
    if (Object.keys(result).length >= 5) {
      const fg = result.fg || "#cccccc";
      const eb = result.bg;
      const ac = result.accent || fg;
      const ch = chromeColorsFrom(result.sidebar || eb, fg, ac);
      for (const key of ALL_COLOR_KEYS) {
        if (!result[key]) {
          if (key === "lineNumber") result[key] = adjustLightness(eb, 20);
          else if (key === "lineNumberActive") result[key] = ac;
          else if (Object.prototype.hasOwnProperty.call(ch, key)) result[key] = ch[key];
          else result[key] = fg;
        }
        if (result[key].length === 9) result[key] = result[key].slice(0, 7);
        result[key] = result[key].toLowerCase();
      }
      return { name: obj.name || "Imported", colors: result };
    }
  }

  // VS Code theme JSON: { colors: { "editor.background": ... }, tokenColors: [...] }
  if (obj.colors) {
    const c = obj.colors;
    const tc = obj.tokenColors || [];

    const findToken = (scopes) => {
      for (const entry of tc) {
        const entryScopes = Array.isArray(entry.scope) ? entry.scope : [entry.scope];
        for (const s of scopes) {
          if (entryScopes.includes(s) && entry.settings?.foreground) return entry.settings.foreground;
        }
      }
      return null;
    };

    const result = {
      bg: c["editor.background"],
      sidebar: c["sideBar.background"] || c["editor.background"],
      activityBar: c["activityBar.background"] || c["sideBar.background"] || c["editor.background"],
      fg: c["editor.foreground"],
      accent: c["activityBarBadge.background"] || c["focusBorder"]?.replace(/[0-9a-f]{2}$/i, '') || c["button.background"],
      lineNumber: c["editorLineNumber.foreground"],
      lineNumberActive: c["editorLineNumber.activeForeground"],
      listActiveBg: c["list.activeSelectionBackground"],
      listActiveFg: c["list.activeSelectionForeground"],
      listInactiveBg: c["list.inactiveSelectionBackground"],
      activityIcon: c["activityBar.foreground"],
      activityIconInactive: c["activityBar.inactiveForeground"],
      activityBarActive: c["activityBar.activeBorder"],
      selectionBg: c["editor.selectionBackground"],
      selectionHighlight: c["editor.selectionHighlightBackground"],
      inactiveSelectBg: c["editor.inactiveSelectionBackground"],
      statusBarFg: c["statusBar.foreground"],
      comment: findToken(["comment", "punctuation.definition.comment"]),
      keyword: findToken(["keyword", "storage.type"]),
      string: findToken(["string", "string.quoted"]),
      function: findToken(["entity.name.function", "support.function"]),
      type: findToken(["entity.name.type", "support.type"]),
      variable: findToken(["variable", "variable.other"]),
      number: findToken(["constant.numeric", "constant.language"]),
    };

    // Fill gaps with fg (line numbers default from editor bg / accent)
    const fg = result.fg || "#cccccc";
    const eb = result.bg || "#1a1a1a";
    const ac = result.accent || fg;
    const ch = chromeColorsFrom(result.sidebar || eb, fg, ac);
    for (const key of ALL_COLOR_KEYS) {
      if (!result[key]) {
        if (key === "lineNumber") result[key] = adjustLightness(eb, 20);
        else if (key === "lineNumberActive") result[key] = ac;
        else if (Object.prototype.hasOwnProperty.call(ch, key)) result[key] = ch[key];
        else result[key] = fg;
      }
      // Normalize — strip alpha if present
      if (result[key].length === 9) result[key] = result[key].slice(0, 7);
      result[key] = result[key].toLowerCase();
    }
    return { name: obj.name || "Imported", colors: result };
  }

  throw new Error("Unrecognized format");
}

// --- Components ---
function HSLSlider({ label, value, min, max, gradient, thumbColor, onChange }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, height: 18 }}>
      <span style={{ fontSize: 9, color: "#666", width: 10, fontWeight: 600, flexShrink: 0 }}>{label}</span>
      <div style={{ flex: 1, position: "relative", height: 10 }}>
        <div style={{
          position: "absolute", inset: 0, borderRadius: 5,
          background: gradient, border: "1px solid rgba(255,255,255,0.08)",
        }} />
        <input type="range" min={min} max={max} value={value}
          onChange={e => onChange(parseInt(e.target.value))}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", margin: 0 }}
        />
        <div style={{
          position: "absolute", left: `${((value - min) / (max - min)) * 100}%`, top: "50%",
          transform: "translate(-50%, -50%)",
          width: 12, height: 12, borderRadius: "50%",
          background: thumbColor, border: "2px solid #fff",
          boxShadow: "0 0 4px rgba(0,0,0,0.5)", pointerEvents: "none",
        }} />
      </div>
      <span style={{ fontSize: 9, color: "#555", width: 24, textAlign: "right", fontFamily: "monospace", flexShrink: 0 }}>{value}</span>
    </div>
  );
}

function OffsetSlider({ label, channel, value, min, max, onChange, baseHSL }) {
  const stops = 9;
  const gradientColors = Array.from({ length: stops }, (_, i) => {
    const v = min + (i / (stops - 1)) * (max - min);
    const h = channel === "h" ? (baseHSL[0] + v + 360) % 360 : baseHSL[0];
    const s = channel === "s" ? clamp(baseHSL[1] + v, 0, 100) : baseHSL[1];
    const l = channel === "l" ? clamp(baseHSL[2] + v, 0, 100) : baseHSL[2];
    return hslToHex(h, s, l);
  });
  const gradient = `linear-gradient(to right, ${gradientColors.join(", ")})`;
  const resultH = channel === "h" ? (baseHSL[0] + value + 360) % 360 : baseHSL[0];
  const resultS = channel === "s" ? clamp(baseHSL[1] + value, 0, 100) : baseHSL[1];
  const resultL = channel === "l" ? clamp(baseHSL[2] + value, 0, 100) : baseHSL[2];
  const thumbColor = hslToHex(resultH, resultS, resultL);
  const prefix = value >= 0 ? "+" : "";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, height: 16 }}>
      <span style={{ fontSize: 9, color: "#555", width: 10, fontWeight: 600, flexShrink: 0 }}>{label}</span>
      <div style={{ flex: 1, position: "relative", height: 8 }}>
        <div style={{
          position: "absolute", inset: 0, borderRadius: 4,
          background: gradient, border: "1px solid rgba(255,255,255,0.06)",
        }} />
        <input type="range" min={min} max={max} value={value}
          onChange={e => onChange(parseInt(e.target.value))}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", margin: 0 }}
        />
        <div style={{
          position: "absolute", left: `${((-min) / (max - min)) * 100}%`, top: 0, bottom: 0,
          width: 1, background: "rgba(255,255,255,0.15)",
        }} />
        <div style={{
          position: "absolute", left: `${((value - min) / (max - min)) * 100}%`, top: "50%",
          transform: "translate(-50%, -50%)",
          width: 10, height: 10, borderRadius: "50%",
          background: thumbColor, border: "1.5px solid #fff",
          boxShadow: "0 0 3px rgba(0,0,0,0.5)", pointerEvents: "none",
        }} />
      </div>
      <span style={{
        fontSize: 9, fontFamily: "monospace", flexShrink: 0, width: 30, textAlign: "right",
        color: value === 0 ? "#444" : value > 0 ? "#8b8" : "#b88",
      }}>{prefix}{value}</span>
    </div>
  );
}

function ColorCell({ colorKey, label, hex, onChange, isExpanded, onToggle }) {
  const [h, s, l] = hexToHSL(hex);
  const updateHSL = (newH, newS, newL) => onChange(colorKey, hslToHex(newH, newS, newL));

  return (
    <div style={{
      background: "#1a1a1a", borderRadius: 10,
      border: isExpanded ? `1px solid ${hex}44` : "1px solid #2a2a2a",
      overflow: "hidden", transition: "border-color 0.15s",
    }}>
      <div onClick={onToggle} style={{
        display: "flex", alignItems: "center", gap: 10,
        padding: "8px 10px", cursor: "pointer", userSelect: "none",
      }}>
        <div style={{ position: "relative" }}>
          <div style={{
            width: 32, height: 32, borderRadius: 8, background: hex,
            border: "1px solid rgba(255,255,255,0.1)",
            boxShadow: isExpanded ? `0 0 12px ${hex}33` : "none",
          }} />
          <input type="color" value={hex}
            onChange={e => onChange(colorKey, e.target.value)}
            onClick={e => e.stopPropagation()}
            style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%" }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "#ddd", lineHeight: 1.3 }}>{label}</div>
          <div style={{ fontSize: 10, fontFamily: "monospace", color: "#777", lineHeight: 1.3 }}>{hex.toUpperCase()}</div>
        </div>
        <span style={{
          fontSize: 10, color: "#555",
          transform: isExpanded ? "rotate(180deg)" : "rotate(0)",
          transition: "transform 0.15s",
        }}>▼</span>
      </div>
      {isExpanded && (
        <div style={{ padding: "4px 10px 10px", display: "flex", flexDirection: "column", gap: 4, borderTop: "1px solid #222" }}>
          <HSLSlider label="H" value={h} min={0} max={359} gradient={hueGradient(s, l)} thumbColor={hex} onChange={v => updateHSL(v, s, l)} />
          <HSLSlider label="S" value={s} min={0} max={100} gradient={satGradient(h, l)} thumbColor={hex} onChange={v => updateHSL(h, v, l)} />
          <HSLSlider label="L" value={l} min={0} max={100} gradient={lightGradient(h, s)} thumbColor={hex} onChange={v => updateHSL(h, s, v)} />
          <div style={{ fontSize: 9, fontFamily: "monospace", color: "#555", marginTop: 2 }}>hsl({h}, {s}%, {l}%)</div>
        </div>
      )}
    </div>
  );
}

function WorkbenchRelational({ baseHex, onBaseChange, offsets, onOffsetChange, derivedColors }) {
  const baseHSL = hexToHSL(baseHex);
  const [expandedDerived, setExpandedDerived] = useState(null);

  return (
    <div>
      <div style={{
        background: "#1a1a1a", borderRadius: 10, border: "1px solid #2a2a2a",
        overflow: "hidden", marginBottom: 8,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px" }}>
          <div style={{ position: "relative" }}>
            <div style={{
              width: 36, height: 36, borderRadius: 8, background: baseHex,
              border: "2px solid rgba(255,255,255,0.15)",
              boxShadow: `0 0 16px ${baseHex}44`,
            }} />
            <input type="color" value={baseHex} onChange={e => onBaseChange(e.target.value)}
              style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%" }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#eee", lineHeight: 1.3 }}>Base</div>
            <div style={{ fontSize: 10, fontFamily: "monospace", color: "#888", lineHeight: 1.3 }}>
              {baseHex.toUpperCase()}
              <span style={{ color: "#555", marginLeft: 6 }}>H{baseHSL[0]} S{baseHSL[1]} L{baseHSL[2]}</span>
            </div>
          </div>
        </div>
        <div style={{ padding: "4px 10px 10px", borderTop: "1px solid #222", display: "flex", flexDirection: "column", gap: 4 }}>
          <HSLSlider label="H" value={baseHSL[0]} min={0} max={359}
            gradient={hueGradient(baseHSL[1], baseHSL[2])} thumbColor={baseHex}
            onChange={v => onBaseChange(hslToHex(v, baseHSL[1], baseHSL[2]))} />
          <HSLSlider label="S" value={baseHSL[1]} min={0} max={100}
            gradient={satGradient(baseHSL[0], baseHSL[2])} thumbColor={baseHex}
            onChange={v => onBaseChange(hslToHex(baseHSL[0], v, baseHSL[2]))} />
          <HSLSlider label="L" value={baseHSL[2]} min={0} max={100}
            gradient={lightGradient(baseHSL[0], baseHSL[1])} thumbColor={baseHex}
            onChange={v => onBaseChange(hslToHex(baseHSL[0], baseHSL[1], v))} />
        </div>
      </div>

      {WORKBENCH_DERIVED.map(({ key, label }) => {
        const offset = offsets[key];
        const resultHex = derivedColors[key];
        const isOpen = expandedDerived === key;
        return (
          <div key={key} style={{
            background: "#1a1a1a", borderRadius: 10,
            border: isOpen ? `1px solid ${resultHex}44` : "1px solid #2a2a2a",
            overflow: "hidden", marginBottom: 6, transition: "border-color 0.15s",
          }}>
            <div onClick={() => setExpandedDerived(prev => prev === key ? null : key)}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", cursor: "pointer", userSelect: "none" }}>
              <div style={{ width: 24, height: 24, borderRadius: 6, background: resultHex, border: "1px solid rgba(255,255,255,0.1)", flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: "#ccc", lineHeight: 1.2 }}>{label}</div>
                <div style={{ fontSize: 9, fontFamily: "monospace", color: "#666", lineHeight: 1.2 }}>
                  {resultHex.toUpperCase()}
                  <span style={{ color: "#444", marginLeft: 4 }}>
                    H{offset.h >= 0 ? "+" : ""}{offset.h} S{offset.s >= 0 ? "+" : ""}{offset.s} L{offset.l >= 0 ? "+" : ""}{offset.l}
                  </span>
                </div>
              </div>
              <svg width="14" height="14" viewBox="0 0 14 14">
                <circle cx="7" cy="3" r="2" fill={baseHex} stroke="rgba(255,255,255,0.2)" strokeWidth="0.5" />
                <line x1="7" y1="5" x2="7" y2="9" stroke="rgba(255,255,255,0.15)" strokeWidth="1" />
                <circle cx="7" cy="11" r="2" fill={resultHex} stroke="rgba(255,255,255,0.2)" strokeWidth="0.5" />
              </svg>
              <span style={{ fontSize: 10, color: "#555", transform: isOpen ? "rotate(180deg)" : "rotate(0)", transition: "transform 0.15s" }}>▼</span>
            </div>
            {isOpen && (
              <div style={{ padding: "4px 10px 10px", borderTop: "1px solid #222", display: "flex", flexDirection: "column", gap: 3 }}>
                <OffsetSlider label="H" channel="h" value={offset.h} min={-180} max={180} baseHSL={baseHSL} onChange={v => onOffsetChange(key, { ...offset, h: v })} />
                <OffsetSlider label="S" channel="s" value={offset.s} min={-100} max={100} baseHSL={baseHSL} onChange={v => onOffsetChange(key, { ...offset, s: v })} />
                <OffsetSlider label="L" channel="l" value={offset.l} min={-100} max={100} baseHSL={baseHSL} onChange={v => onOffsetChange(key, { ...offset, l: v })} />
                <button onClick={() => onOffsetChange(key, { h: 0, s: 0, l: 0 })}
                  style={{ marginTop: 2, alignSelf: "flex-start", background: "#222", border: "1px solid #333", color: "#777", padding: "2px 8px", borderRadius: 4, fontSize: 9, cursor: "pointer" }}>
                  Reset offsets
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PaletteMap({
  colorKeys,
  mapColors,
  linkedWorkbench,
  syntaxLinked,
  expanded,
  onToggleKey,
  onHueLightnessChange,
  onHueLightnessPreview,
  onTempPreviewEnd,
  onBaseCmdDragStart,
  onBaseHueLightnessIsolate,
  onBaseCmdDragEnd,
  previewActive,
  height = 152,
}) {
  const mapRef = useRef(null);
  const [dragging, setDragging] = useState(null);
  const draggingRef = useRef(null);
  const didDragRef = useRef(false);
  const tempModeRef = useRef(false);
  const baseIsolateRef = useRef(false);

  const hlFromClient = useCallback((clientX, clientY) => {
    const el = mapRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const x = clamp((clientX - r.left) / r.width, 0, 1);
    const y = clamp((clientY - r.top) / r.height, 0, 1);
    // Map [0,1] -> 0..359 so 0° is only at the left edge (avoids 0° duplicated at right from round(x*360)->360->0)
    const h = Math.round(x * 359);
    const l = Math.round((1 - y) * 100);
    return { h, l };
  }, []);

  const applyDrag = useCallback((e, key) => {
    const hl = hlFromClient(e.clientX, e.clientY);
    if (hl) onHueLightnessChange(key, hl.h, hl.l);
  }, [hlFromClient, onHueLightnessChange]);

  const applyPreview = useCallback((e, key) => {
    const hl = hlFromClient(e.clientX, e.clientY);
    if (hl) onHueLightnessPreview(key, hl.h, hl.l);
  }, [hlFromClient, onHueLightnessPreview]);

  return (
    <div style={{ marginBottom: 16, padding: 10, background: "#151515", borderRadius: 10, border: "1px solid #222" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: "#555", textTransform: "uppercase", letterSpacing: "0.1em" }}>Palette Map (Hue × Lightness)</div>
        {previewActive && (
          <span style={{ fontSize: 8, fontWeight: 700, color: "#c9a227", textTransform: "uppercase", letterSpacing: "0.06em", flexShrink: 0 }}>Preview</span>
        )}
      </div>
      <div style={{ fontSize: 8, color: "#666", marginBottom: 8, lineHeight: 1.45 }}>
        Drag for hue (→) and lightness (↑↓). Saturation stays fixed in the expanded sliders.
        <span style={{ color: "#777" }}> Workbench <span style={{ fontWeight: 700, color: "#999" }}>Linked</span>: ⌘/Ctrl-drag <span style={{ fontWeight: 700, color: "#999" }}>base</span> to shift only the background; other linked colors keep the same hex (offsets update). Other dots: ⌘/Ctrl-drag = preview, release to revert. Syntax linked: ⌘/Ctrl-drag = preview.</span>
      </div>
      <div
        ref={mapRef}
        style={{
          position: "relative",
          height,
          touchAction: "none",
          borderRadius: 8,
          background: "#0d0d0d",
          border: previewActive ? "1px solid rgba(201,162,39,0.45)" : "1px solid #2a2a2a",
          boxShadow: previewActive ? "0 0 0 1px rgba(201,162,39,0.12)" : "none",
        }}
      >
        {[0, 25, 50, 75, 100].map(lv => (
          <div key={lv} style={{ position: "absolute", left: 0, right: 0, top: `${100 - lv}%`, height: 1, background: "#252525", pointerEvents: "none" }} />
        ))}
        {colorKeys.map((key) => {
          const hex = mapColors[key];
          if (!hex) return null;
          const [h, s, l] = hexToHSL(hex);
          const isDragging = dragging === key;
          return (
            <div
              key={key}
              onPointerDown={(e) => {
                e.preventDefault();
                didDragRef.current = false;
                const cmd = e.metaKey || e.ctrlKey;
                baseIsolateRef.current = cmd && key === "bg" && linkedWorkbench;
                tempModeRef.current = cmd && !baseIsolateRef.current && supportsCmdTempPaletteDrag(key, linkedWorkbench, syntaxLinked);
                draggingRef.current = key;
                setDragging(key);
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch (_) { /* ignore */ }
                if (baseIsolateRef.current) onBaseCmdDragStart();
                else if (tempModeRef.current) applyPreview(e, key);
                else applyDrag(e, key);
              }}
              onPointerMove={(e) => {
                if (draggingRef.current !== key) return;
                didDragRef.current = true;
                if (baseIsolateRef.current && key === "bg") {
                  const hl = hlFromClient(e.clientX, e.clientY);
                  if (hl) onBaseHueLightnessIsolate(hl.h, hl.l);
                } else if (tempModeRef.current) applyPreview(e, key);
                else applyDrag(e, key);
              }}
              onPointerUp={(e) => {
                if (draggingRef.current !== key) return;
                try {
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                } catch (_) { /* ignore */ }
                const wasBaseIsolate = baseIsolateRef.current && key === "bg";
                const wasTemp = tempModeRef.current;
                draggingRef.current = null;
                baseIsolateRef.current = false;
                tempModeRef.current = false;
                setDragging(null);
                if (wasBaseIsolate) onBaseCmdDragEnd();
                else if (wasTemp) onTempPreviewEnd();
                else if (!didDragRef.current) onToggleKey(key);
              }}
              onPointerCancel={(e) => {
                const wasBaseIsolate = baseIsolateRef.current && key === "bg";
                const wasTemp = tempModeRef.current;
                draggingRef.current = null;
                baseIsolateRef.current = false;
                tempModeRef.current = false;
                setDragging(null);
                try {
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                } catch (_) { /* ignore */ }
                if (wasBaseIsolate) onBaseCmdDragEnd();
                else if (wasTemp) onTempPreviewEnd();
              }}
              style={{
                position: "absolute",
                left: `${(h / 359) * 100}%`,
                top: `${100 - l}%`,
                width: expanded === key || isDragging ? 14 : 10,
                height: expanded === key || isDragging ? 14 : 10,
                borderRadius: "50%",
                background: hex,
                border: expanded === key ? "2px solid #fff" : isDragging ? "2px solid rgba(255,255,255,0.85)" : "1.5px solid rgba(255,255,255,0.35)",
                transform: "translate(-50%, -50%)",
                cursor: isDragging ? "grabbing" : "grab",
                transition: isDragging ? "none" : "width 0.1s, height 0.1s, border 0.1s",
                zIndex: expanded === key || isDragging ? 12 : 1,
                boxShadow: "0 1px 4px rgba(0,0,0,0.5)",
              }}
              title={`${key}: H${h} S${s} L${l} — drag to adjust hue/lightness`}
            />
          );
        })}
        <span style={{ position: "absolute", bottom: -16, left: 0, fontSize: 8, color: "#444", pointerEvents: "none" }}>0°</span>
        <span style={{ position: "absolute", bottom: -16, right: 0, fontSize: 8, color: "#444", pointerEvents: "none" }}>360°</span>
        <span style={{ position: "absolute", top: 2, left: 2, fontSize: 8, color: "#555", pointerEvents: "none" }}>light</span>
        <span style={{ position: "absolute", bottom: 2, left: 2, fontSize: 8, color: "#555", pointerEvents: "none" }}>dark</span>
      </div>
    </div>
  );
}

// --- Import Modal ---
function ImportModal({ onImport, onClose, accentColor }) {
  const [text, setText] = useState("");
  const [error, setError] = useState(null);
  const textareaRef = useRef(null);

  useEffect(() => { textareaRef.current?.focus(); }, []);

  const handleImport = () => {
    try {
      const result = parseImportedJSON(text.trim());
      onImport(result);
      onClose();
    } catch (e) {
      setError(e.message || "Invalid JSON");
    }
  };

  const handlePaste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      setText(clip);
      setError(null);
    } catch (e) { /* clipboard access denied */ }
  };

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 1000,
      background: "rgba(0,0,0,0.7)", backdropFilter: "blur(4px)",
      display: "flex", alignItems: "center", justifyContent: "center",
      padding: 20,
    }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{
        background: "#1a1a1a", borderRadius: 14, border: "1px solid #333",
        width: "100%", maxWidth: 560, maxHeight: "80vh",
        display: "flex", flexDirection: "column", overflow: "hidden",
      }}>
        <div style={{ padding: "14px 16px", borderBottom: "1px solid #222", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: "#eee" }}>Import Theme</span>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "#666", fontSize: 18, cursor: "pointer", padding: "0 4px" }}>×</button>
        </div>

        <div style={{ padding: 16, flex: 1, display: "flex", flexDirection: "column", gap: 10, overflow: "auto" }}>
          <div style={{ fontSize: 11, color: "#888", lineHeight: 1.5 }}>
            Paste a VS Code theme JSON (<code style={{ background: "#222", padding: "1px 4px", borderRadius: 3, fontSize: 10 }}>color-theme.json</code>) or a flat config like:
          </div>
          <pre style={{
            margin: 0, padding: 10, background: "#111", borderRadius: 8, border: "1px solid #222",
            fontSize: 10, lineHeight: 1.5, color: "#777", fontFamily: "monospace",
          }}>{`{
  "bg": "#1a1a2e",
  "sidebar": "#16213e",
  "activityBar": "#0f3460",
  "fg": "#e0e0e0",
  "accent": "#e94560",
  "comment": "#6a6a8a",
  "keyword": "#c792ea",
  "string": "#c3e88d",
  "function": "#82aaff",
  "type": "#ffcb6b",
  "variable": "#f07178",
  "number": "#f78c6c"
}`}</pre>

          <div style={{ display: "flex", gap: 6 }}>
            <button onClick={handlePaste} style={{
              background: "#222", border: "1px solid #333", color: "#aaa",
              padding: "4px 10px", borderRadius: 6, fontSize: 10, cursor: "pointer",
            }}>Paste from clipboard</button>
          </div>

          <textarea
            ref={textareaRef}
            value={text}
            onChange={e => { setText(e.target.value); setError(null); }}
            placeholder="Paste JSON here..."
            style={{
              flex: 1, minHeight: 120, padding: 10, background: "#111",
              border: error ? "1px solid #e94560" : "1px solid #333",
              borderRadius: 8, color: "#ddd", fontSize: 11, fontFamily: "monospace",
              lineHeight: 1.5, resize: "vertical",
            }}
          />

          {error && (
            <div style={{ fontSize: 10, color: "#e94560", padding: "4px 0" }}>
              {error}
            </div>
          )}
        </div>

        <div style={{
          padding: "12px 16px", borderTop: "1px solid #222",
          display: "flex", justifyContent: "flex-end", gap: 8,
        }}>
          <button onClick={onClose} style={{
            background: "#222", border: "1px solid #333", color: "#aaa",
            padding: "6px 14px", borderRadius: 8, fontSize: 11, cursor: "pointer",
          }}>Cancel</button>
          <button onClick={handleImport} disabled={!text.trim()} style={{
            background: text.trim() ? accentColor : "#333",
            color: text.trim() ? getContrastColor(accentColor) : "#666",
            border: "none", padding: "6px 14px", borderRadius: 8,
            fontSize: 11, fontWeight: 600, cursor: text.trim() ? "pointer" : "default",
          }}>Import</button>
        </div>
      </div>
    </div>
  );
}

const SAMPLE_CODE = [
  { text: "// Theme Studio Preview", scope: "comment" },
  { text: "import ", scope: "keyword" }, { text: "{ useState }", scope: "variable" },
  { text: " from ", scope: "keyword" }, { text: '"react"', scope: "string" },
  { text: "", scope: "plain" },
  { text: "interface ", scope: "keyword" }, { text: "ThemeConfig", scope: "type" },
  { text: " {", scope: "plain" },
  { text: "  name", scope: "variable" }, { text: ": ", scope: "plain" }, { text: "string", scope: "type" },
  { text: "  version", scope: "variable" }, { text: ": ", scope: "plain" }, { text: "number", scope: "type" },
  { text: "  accent", scope: "variable" }, { text: ": ", scope: "plain" }, { text: "string", scope: "type" },
  { text: "}", scope: "plain" },
  { text: "", scope: "plain" },
  { text: "function ", scope: "keyword" }, { text: "createTheme", scope: "function" },
  { text: "(config: ", scope: "plain" }, { text: "ThemeConfig", scope: "type" }, { text: ") {", scope: "plain" },
  { text: "  const ", scope: "keyword" }, { text: "palette", scope: "variable" },
  { text: " = ", scope: "plain" }, { text: "generateColors", scope: "function" }, { text: "()", scope: "plain" },
  { text: "  const ", scope: "keyword" }, { text: "ratio", scope: "variable" },
  { text: " = ", scope: "plain" }, { text: "1.618", scope: "number" },
  { text: "  const ", scope: "keyword" }, { text: "steps", scope: "variable" },
  { text: " = ", scope: "plain" }, { text: "12", scope: "number" },
  { text: '  return ', scope: "keyword" }, { text: '{ ...config, palette }', scope: "plain" },
  { text: "}", scope: "plain" },
  { text: "", scope: "plain" },
  { text: "export default ", scope: "keyword" }, { text: "createTheme", scope: "function" },
  { text: "({", scope: "plain" },
  { text: '  name: ', scope: "variable" }, { text: '"Studio Dark"', scope: "string" },
  { text: "  version: ", scope: "variable" }, { text: "2", scope: "number" },
  { text: '  accent: ', scope: "variable" }, { text: '"#e94560"', scope: "string" },
  { text: "})", scope: "plain" },
];

// --- Main ---
export default function ThemeStudio() {
  const [loading, setLoading] = useState(true);
  const [themeName, setThemeName] = useState("My Custom Theme");
  const [linked, setLinked] = useState(true);
  const [baseHex, setBaseHex] = useState(DEFAULT.bg);
  const [offsets, setOffsets] = useState(() => computeOffsets(DEFAULT));
  const [indColors, setIndColors] = useState(() => buildIndColorsFromImport(DEFAULT));
  const [syntaxColors, setSyntaxColors] = useState({
    comment: DEFAULT.comment, keyword: DEFAULT.keyword, string: DEFAULT.string,
    function: DEFAULT.function, type: DEFAULT.type, variable: DEFAULT.variable, number: DEFAULT.number,
  });
  const [syntaxLinked, setSyntaxLinked] = useState(false);
  const [syntaxBaseL, setSyntaxBaseL] = useState(0); // global L offset for all syntax colors
  const [syntaxRefColors, setSyntaxRefColors] = useState({ // reference HS+L per key (captured when entering linked mode)
    comment: DEFAULT.comment, keyword: DEFAULT.keyword, string: DEFAULT.string,
    function: DEFAULT.function, type: DEFAULT.type, variable: DEFAULT.variable, number: DEFAULT.number,
  });
  const [expanded, setExpanded] = useState(null);
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState("split");
  const [saveIndicator, setSaveIndicator] = useState(false);
  const [paletteTemp, setPaletteTemp] = useState(null);
  const [beamLive, setBeamLive] = useState(false);
  const baseCmdDerivedSnapshotRef = useRef(null);
  const baseCmdSatRef = useRef(null);

  // Load persisted state on mount
  useEffect(() => {
    (async () => {
      const saved = await loadState();
      if (saved) {
        if (saved.themeName) setThemeName(saved.themeName);
        if (saved.linked !== undefined) setLinked(saved.linked);
        if (saved.baseHex) setBaseHex(saved.baseHex);
        if (saved.offsets) setOffsets(saved.offsets);
        if (saved.indColors) {
          setIndColors(buildIndColorsFromImport({ ...DEFAULT, ...saved.indColors }));
        }
        if (saved.syntaxColors) setSyntaxColors(saved.syntaxColors);
        if (saved.syntaxLinked !== undefined) setSyntaxLinked(saved.syntaxLinked);
        if (saved.syntaxBaseL !== undefined) setSyntaxBaseL(saved.syntaxBaseL);
        if (saved.syntaxRefColors) setSyntaxRefColors(saved.syntaxRefColors);
        if (saved.view) setView(saved.view);
      }
      setLoading(false);
    })();
  }, []);

  // Auto-save on every change (debounced)
  const saveTimer = useRef(null);
  useEffect(() => {
    if (loading) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveState({ themeName, linked, baseHex, offsets, indColors, syntaxColors, syntaxLinked, syntaxBaseL, syntaxRefColors, view });
      setSaveIndicator(true);
      setTimeout(() => setSaveIndicator(false), 800);
    }, 300);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [themeName, linked, baseHex, offsets, indColors, syntaxColors, syntaxLinked, syntaxBaseL, syntaxRefColors, view, loading]);

  useEffect(() => {
    setPaletteTemp(null);
    baseCmdDerivedSnapshotRef.current = null;
    baseCmdSatRef.current = null;
  }, [linked, syntaxLinked]);

  const baseHSL = hexToHSL(baseHex);
  const derivedWorkbench = useMemo(() => {
    const result = {};
    for (const { key } of WORKBENCH_DERIVED) result[key] = applyOffset(baseHSL, offsets[key]);
    return result;
  }, [baseHex, offsets]);

  // Compute effective syntax colors when in linked mode
  const effectiveSyntax = useMemo(() => {
    if (!syntaxLinked) return syntaxColors;
    const result = {};
    for (const { key } of SYNTAX_KEYS) {
      const [h, s, l] = hexToHSL(syntaxRefColors[key]);
      result[key] = hslToHex(h, s, clamp(l + syntaxBaseL, 0, 100));
    }
    return result;
  }, [syntaxLinked, syntaxColors, syntaxRefColors, syntaxBaseL]);

  const colors = useMemo(() => {
    const indUi = Object.fromEntries(INDEPENDENT_UI_KEYS.map(k => [k, indColors[k]]));
    if (linked) {
      return { bg: baseHex, ...derivedWorkbench, ...effectiveSyntax, ...indUi };
    }
    return { ...indColors, ...effectiveSyntax };
  }, [linked, baseHex, derivedWorkbench, indColors, effectiveSyntax]);

  const displayColors = useMemo(() => {
    if (!paletteTemp) return colors;
    return { ...colors, [paletteTemp.key]: paletteTemp.hex };
  }, [colors, paletteTemp]);

  const updateSyntaxColor = useCallback((key, value) => { setSyntaxColors(prev => ({ ...prev, [key]: value })); }, []);
  const updateIndColor = useCallback((key, value) => { setIndColors(prev => ({ ...prev, [key]: value })); }, []);
  const updateOffset = useCallback((key, newOffset) => { setOffsets(prev => ({ ...prev, [key]: newOffset })); }, []);

  const toggleSyntaxLinked = useCallback(() => {
    if (!syntaxLinked) {
      // Entering linked: snapshot current syntax colors as reference, reset offset
      setSyntaxRefColors({ ...syntaxColors });
      setSyntaxBaseL(0);
    } else {
      // Leaving linked: bake the current effective colors into syntaxColors
      setSyntaxColors({ ...effectiveSyntax });
    }
    setSyntaxLinked(prev => !prev);
  }, [syntaxLinked, syntaxColors, effectiveSyntax]);

  const handleSyntaxBaseL = useCallback((newL) => {
    setSyntaxBaseL(newL);
  }, []);

  const applyColorSet = useCallback((name, c) => {
    setThemeName(name);
    setBaseHex(c.bg);
    setOffsets(computeOffsets(c));
    setIndColors(buildIndColorsFromImport(c));
    const syn = { comment: c.comment, keyword: c.keyword, string: c.string, function: c.function, type: c.type, variable: c.variable, number: c.number };
    setSyntaxColors(syn);
    setSyntaxRefColors(syn);
    setSyntaxBaseL(0);
    setPaletteTemp(null);
    baseCmdDerivedSnapshotRef.current = null;
    baseCmdSatRef.current = null;
  }, []);

  const toggleLinked = useCallback(() => {
    if (!linked) {
      setBaseHex(indColors.bg);
      setOffsets(computeOffsets(indColors));
    } else {
      setIndColors(prev => ({ ...prev, bg: baseHex, ...derivedWorkbench }));
    }
    setLinked(prev => !prev);
  }, [linked, indColors, baseHex, derivedWorkbench]);

  const toggleExpand = useCallback((key) => { setExpanded(prev => prev === key ? null : key); }, []);

  const handlePaletteMapHL = useCallback((key, h, l) => {
    const curHex = colors[key];
    if (!curHex) return;
    const [, sat] = hexToHSL(curHex);
    const newHex = hslToHex(h, sat, l);

    if (key === "bg") {
      if (linked) setBaseHex(newHex);
      else updateIndColor("bg", newHex);
      return;
    }
    if (key === "sidebar" || key === "activityBar" || key === "fg" || key === "accent") {
      if (linked) {
        const baseHSL = hexToHSL(baseHex);
        const [th, ts, tl] = hexToHSL(newHex);
        updateOffset(key, {
          h: hueOffsetDerived(baseHSL[0], th),
          s: ts - baseHSL[1],
          l: tl - baseHSL[2],
        });
      } else {
        updateIndColor(key, newHex);
      }
      return;
    }
    if (INDEPENDENT_UI_KEYS.includes(key)) {
      updateIndColor(key, newHex);
      return;
    }
    if (syntaxLinked) {
      const [, es] = hexToHSL(effectiveSyntax[key]);
      const refL = clamp(l - syntaxBaseL, 0, 100);
      setSyntaxRefColors(prev => ({ ...prev, [key]: hslToHex(h, es, refL) }));
    } else {
      updateSyntaxColor(key, newHex);
    }
  }, [colors, linked, baseHex, syntaxLinked, syntaxBaseL, effectiveSyntax, updateIndColor, updateOffset, updateSyntaxColor]);

  const handlePaletteMapPreview = useCallback((key, h, l) => {
    const curHex = colors[key];
    if (!curHex) return;
    const [, sat] = hexToHSL(curHex);
    setPaletteTemp({ key, hex: hslToHex(h, sat, l) });
  }, [colors]);

  const clearPaletteTemp = useCallback(() => { setPaletteTemp(null); }, []);

  const onBaseCmdDragStart = useCallback(() => {
    baseCmdDerivedSnapshotRef.current = {
      sidebar: derivedWorkbench.sidebar,
      activityBar: derivedWorkbench.activityBar,
      fg: derivedWorkbench.fg,
      accent: derivedWorkbench.accent,
    };
    baseCmdSatRef.current = hexToHSL(baseHex)[1];
  }, [derivedWorkbench, baseHex]);

  const handlePaletteMapBaseCmdHL = useCallback((h, l) => {
    const snap = baseCmdDerivedSnapshotRef.current;
    if (snap == null) return;
    const sat = baseCmdSatRef.current ?? hexToHSL(baseHex)[1];
    const newBase = hslToHex(h, sat, l);
    const baseHSL = hexToHSL(newBase);
    const nextOffsets = {};
    for (const { key: k } of WORKBENCH_DERIVED) {
      const [th, ts, tl] = hexToHSL(snap[k]);
      nextOffsets[k] = {
        h: hueOffsetDerived(baseHSL[0], th),
        s: ts - baseHSL[1],
        l: tl - baseHSL[2],
      };
    }
    setBaseHex(newBase);
    setOffsets(nextOffsets);
  }, [baseHex]);

  const onBaseCmdDragEnd = useCallback(() => {
    baseCmdDerivedSnapshotRef.current = null;
    baseCmdSatRef.current = null;
  }, []);

  const handleImport = useCallback(({ name, colors: c }) => {
    applyColorSet(name, c);
  }, [applyColorSet]);

  const scopeToColor = (scope) => ({
    comment: displayColors.comment, keyword: displayColors.keyword, string: displayColors.string,
    function: displayColors.function, type: displayColors.type, variable: displayColors.variable,
    number: displayColors.number, plain: displayColors.fg,
  }[scope] || displayColors.fg);

  const themeJSON = useMemo(() => ({
    name: themeName, type: "dark",
    colors: {
      "editor.background": colors.bg, "editor.foreground": colors.fg,
      "sideBar.background": colors.sidebar, "sideBar.foreground": adjustLightness(colors.fg, -15),
      "activityBar.background": colors.activityBar,
      "activityBar.foreground": colors.activityIcon,
      "activityBar.inactiveForeground": colors.activityIconInactive,
      "activityBar.activeBorder": colors.activityBarActive,
      "activityBarBadge.background": colors.accent, "activityBarBadge.foreground": getContrastColor(colors.accent),
      "statusBar.background": colors.activityBar, "statusBar.foreground": colors.statusBarFg,
      "titleBar.activeBackground": colors.sidebar, "titleBar.activeForeground": colors.fg,
      "tab.activeBackground": colors.bg, "tab.activeForeground": colors.fg,
      "tab.inactiveBackground": colors.sidebar, "tab.inactiveForeground": adjustLightness(colors.fg, -30),
      "editorGroupHeader.tabsBackground": colors.sidebar,
      "editorLineNumber.foreground": colors.lineNumber,
      "editorLineNumber.activeForeground": colors.lineNumberActive,
      "editor.lineHighlightBackground": adjustLightness(colors.bg, 5),
      "editor.selectionBackground": hexWithAlpha(colors.selectionBg, "66"),
      "editor.selectionHighlightBackground": hexWithAlpha(colors.selectionHighlight, "44"),
      "editor.inactiveSelectionBackground": hexWithAlpha(colors.inactiveSelectBg, "33"),
      "focusBorder": colors.accent + "80",
      "input.background": adjustLightness(colors.bg, 5), "input.foreground": colors.fg,
      "button.background": colors.accent, "button.foreground": getContrastColor(colors.accent),
      "list.activeSelectionBackground": colors.listActiveBg,
      "list.activeSelectionForeground": colors.listActiveFg,
      "list.inactiveSelectionBackground": colors.listInactiveBg,
      "list.hoverBackground": adjustLightness(colors.sidebar, 5),
      "terminal.background": colors.bg, "terminal.foreground": colors.fg,
      "panel.background": colors.sidebar,
      "badge.background": colors.accent, "badge.foreground": getContrastColor(colors.accent),
    },
    tokenColors: [
      { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: colors.comment, fontStyle: "italic" } },
      { scope: ["keyword", "storage.type", "storage.modifier"], settings: { foreground: colors.keyword } },
      { scope: ["string", "string.quoted"], settings: { foreground: colors.string } },
      { scope: ["entity.name.function", "support.function"], settings: { foreground: colors.function } },
      { scope: ["entity.name.type", "support.type", "support.class"], settings: { foreground: colors.type } },
      { scope: ["variable", "variable.other", "variable.parameter"], settings: { foreground: colors.variable } },
      { scope: ["constant.numeric", "constant.language"], settings: { foreground: colors.number } },
      { scope: ["entity.name.tag"], settings: { foreground: colors.keyword } },
      { scope: ["entity.other.attribute-name"], settings: { foreground: colors.accent, fontStyle: "italic" } },
      { scope: ["punctuation"], settings: { foreground: adjustLightness(colors.fg, -20) } },
    ]
  }), [colors, themeName]);

  const tokenBeam = useTokenBeamSync(themeJSON, { enabled: beamLive });

  const exportStr = JSON.stringify(themeJSON, null, 2);
  const handleCopy = () => { navigator.clipboard.writeText(exportStr); setCopied(true); setTimeout(() => setCopied(false), 2000); };

  const handleDownloadVSIX = () => {
    const { blob, filename } = generateVSIX(themeName, themeJSON);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };
  const activeLineColor = adjustLightness(displayColors.bg, 5);
  const showMatrix = view === "matrix" || view === "split";
  const showPreview = view === "preview" || view === "split";

  if (loading) {
    return (
      <div style={{
        fontFamily: "'Inter', -apple-system, system-ui, sans-serif",
        background: "#111", color: "#555", minHeight: "100vh",
        display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13,
      }}>Loading theme…</div>
    );
  }

  return (
    <div style={{
      fontFamily: "'Inter', -apple-system, system-ui, sans-serif",
      background: "#111", color: "#e0e0e0",
      minHeight: "100vh", display: "flex", flexDirection: "column",
    }}>
      {showImport && <ImportModal onImport={handleImport} onClose={() => setShowImport(false)} accentColor={displayColors.accent} />}

      {/* Top bar */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "10px 14px", borderBottom: "1px solid #222",
        flexWrap: "wrap", gap: 8,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: "-0.02em" }}>Theme Studio</span>
          <input type="text" value={themeName} onChange={e => setThemeName(e.target.value)}
            style={{
              background: "#1a1a1a", border: "1px solid #333", color: "#fff",
              padding: "3px 8px", borderRadius: 6, fontSize: 12, width: 150,
            }}
          />
          {/* Save indicator */}
          <span style={{
            fontSize: 9, color: saveIndicator ? "#5a5" : "#333",
            transition: "color 0.3s",
          }}>{saveIndicator ? "saved" : ""}</span>
        </div>
        <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
          {Object.keys(PRESETS).map(name => (
            <button key={name} onClick={() => applyColorSet(name, PRESETS[name])}
              style={{
                background: "#222", border: "1px solid #333", color: "#aaa",
                padding: "3px 8px", borderRadius: 6, fontSize: 10, cursor: "pointer",
              }}>{name}</button>
          ))}
          <div style={{ width: 1, height: 20, background: "#333", margin: "0 4px" }} />
          {["matrix", "split", "preview"].map(v => (
            <button key={v} onClick={() => setView(v)}
              style={{
                background: view === v ? "#333" : "transparent",
                border: `1px solid ${view === v ? "#555" : "#333"}`,
                color: view === v ? "#fff" : "#666",
                padding: "3px 8px", borderRadius: 6, fontSize: 10,
                cursor: "pointer", textTransform: "capitalize",
              }}>{v}</button>
          ))}
          <div style={{ width: 1, height: 20, background: "#333", margin: "0 4px" }} />
          <button onClick={() => setShowImport(true)}
            style={{
              background: "#222", border: "1px solid #333", color: "#ccc",
              padding: "3px 10px", borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: "pointer",
            }}>Import</button>
          <button onClick={() => setShowExport(!showExport)}
            style={{
              background: showExport ? displayColors.accent : "#222",
              color: showExport ? getContrastColor(displayColors.accent) : "#ccc",
              border: "none", padding: "3px 10px", borderRadius: 6,
              fontSize: 10, fontWeight: 600, cursor: "pointer",
            }}>{showExport ? "Close Export" : "Export"}</button>
          <button onClick={handleDownloadVSIX}
            style={{
              background: displayColors.accent, color: getContrastColor(displayColors.accent),
              border: "none", padding: "3px 10px", borderRadius: 6,
              fontSize: 10, fontWeight: 700, cursor: "pointer",
              boxShadow: `0 0 8px ${displayColors.accent}33`,
            }}>Install .vsix</button>
          <div style={{ width: 1, height: 20, background: "#333", margin: "0 4px" }} />
          <button
            type="button"
            onClick={() => setBeamLive((v) => !v)}
            title="Stream theme to VS Code via Token Beam (tokenbeam.dev)"
            style={{
              background: beamLive ? "#1a2a1a" : "#222",
              border: `1px solid ${beamLive ? "#3a5a3a" : "#333"}`,
              color: beamLive ? "#9c9" : "#888",
              padding: "3px 10px", borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: "pointer",
            }}
          >Live</button>
          {beamLive && (
            <>
              <span
                style={{
                  fontSize: 9, fontFamily: "ui-monospace, monospace", color: "#888",
                  maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                }}
                title={tokenBeam.sessionToken || ""}
              >
                {tokenBeam.sessionToken
                  ? tokenBeam.sessionToken
                  : tokenBeam.state === "connecting"
                    ? "Connecting…"
                    : "—"}
              </span>
              <button
                type="button"
                disabled={!tokenBeam.sessionToken}
                onClick={() => tokenBeam.sessionToken && navigator.clipboard.writeText(tokenBeam.sessionToken)}
                style={{
                  background: "#222", border: "1px solid #333", color: tokenBeam.sessionToken ? "#ccc" : "#555",
                  padding: "3px 8px", borderRadius: 6, fontSize: 9, cursor: tokenBeam.sessionToken ? "pointer" : "not-allowed",
                }}
              >Copy token</button>
              <span style={{ fontSize: 9, color: tokenBeam.hasPeer ? "#8b8" : "#666" }}>
                {tokenBeam.hasPeer ? "VS Code linked" : "Paste token in VS Code"}
              </span>
              <a
                href="https://tokenbeam.dev/"
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 9, color: displayColors.accent }}
              >Token Beam</a>
            </>
          )}
          {beamLive && tokenBeam.error && (
            <span style={{ fontSize: 9, color: "#c77", maxWidth: 200 }} title={tokenBeam.error}>
              {tokenBeam.error}
            </span>
          )}
        </div>
      </div>

      {/* Main */}
      <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>

        {showMatrix && (
          <div style={{
            width: view === "matrix" ? "100%" : 340,
            flexShrink: 0, overflowY: "auto", padding: 12,
            borderRight: view === "split" ? "1px solid #222" : "none",
          }}>
            <PaletteMap
              colorKeys={ALL_COLOR_KEYS}
              mapColors={displayColors}
              linkedWorkbench={linked}
              syntaxLinked={syntaxLinked}
              expanded={expanded}
              onToggleKey={toggleExpand}
              onHueLightnessChange={handlePaletteMapHL}
              onHueLightnessPreview={handlePaletteMapPreview}
              onTempPreviewEnd={clearPaletteTemp}
              onBaseCmdDragStart={onBaseCmdDragStart}
              onBaseHueLightnessIsolate={handlePaletteMapBaseCmdHL}
              onBaseCmdDragEnd={onBaseCmdDragEnd}
              previewActive={paletteTemp != null}
            />

            {/* Workbench */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, paddingLeft: 2 }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#555", textTransform: "uppercase", letterSpacing: "0.1em" }}>Workbench</div>
                <button onClick={toggleLinked} style={{
                  display: "flex", alignItems: "center", gap: 4,
                  background: linked ? "#1a2a1a" : "#222",
                  border: `1px solid ${linked ? "#3a5a3a" : "#333"}`,
                  color: linked ? "#8b8" : "#888",
                  padding: "2px 8px", borderRadius: 6, fontSize: 9, fontWeight: 600, cursor: "pointer",
                }}>
                  <svg width="10" height="10" viewBox="0 0 10 10">
                    {linked ? (
                      <><circle cx="3" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="7" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /></>
                    ) : (
                      <><circle cx="2.5" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="7.5" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /></>
                    )}
                  </svg>
                  {linked ? "Linked" : "Independent"}
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 8, padding: 4, background: "#151515", borderRadius: 8 }}>
                {[displayColors.bg, displayColors.sidebar, displayColors.activityBar, displayColors.fg, displayColors.accent, displayColors.lineNumber, displayColors.lineNumberActive, displayColors.listActiveBg, displayColors.activityIcon, displayColors.selectionBg].map((c, i) => (
                  <div key={i} style={{ flex: "1 1 12%", minWidth: 20, height: 8, borderRadius: 4, background: c }} />
                ))}
              </div>
              {linked ? (
                <>
                  <WorkbenchRelational baseHex={baseHex} onBaseChange={setBaseHex} offsets={offsets} onOffsetChange={updateOffset} derivedColors={derivedWorkbench} />
                  <div style={{ display: "grid", gridTemplateColumns: view === "matrix" ? "repeat(auto-fill, minmax(240px, 1fr))" : "1fr", gap: 6, marginTop: 8 }}>
                    {[{ key: "lineNumber", label: "Line numbers" }, { key: "lineNumberActive", label: "Active line #" }].map(({ key, label }) => (
                      <ColorCell key={key} colorKey={key} label={label} hex={displayColors[key]} onChange={updateIndColor} isExpanded={expanded === key} onToggle={() => toggleExpand(key)} />
                    ))}
                  </div>
                  <div style={{ fontSize: 9, fontWeight: 700, color: "#555", textTransform: "uppercase", letterSpacing: "0.08em", margin: "12px 0 8px", paddingLeft: 2 }}>UI chrome</div>
                  <div style={{ display: "grid", gridTemplateColumns: view === "matrix" ? "repeat(auto-fill, minmax(240px, 1fr))" : "1fr", gap: 6 }}>
                    {WORKBENCH_CHROME_KEYS.map((key) => (
                      <ColorCell key={key} colorKey={key} label={CHROME_KEY_LABELS[key]} hex={displayColors[key]} onChange={updateIndColor} isExpanded={expanded === key} onToggle={() => toggleExpand(key)} />
                    ))}
                  </div>
                </>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: view === "matrix" ? "repeat(auto-fill, minmax(240px, 1fr))" : "1fr", gap: 6 }}>
                  {[{ key: "bg", label: "Background" }, { key: "sidebar", label: "Sidebar" }, { key: "activityBar", label: "Activity Bar" }, { key: "fg", label: "Foreground" }, { key: "accent", label: "Accent" }, { key: "lineNumber", label: "Line numbers" }, { key: "lineNumberActive", label: "Active line #" }].map(({ key, label }) => (
                    <ColorCell key={key} colorKey={key} label={label} hex={displayColors[key]} onChange={updateIndColor} isExpanded={expanded === key} onToggle={() => toggleExpand(key)} />
                  ))}
                  <div style={{ gridColumn: view === "matrix" ? "1 / -1" : undefined, fontSize: 9, fontWeight: 700, color: "#555", textTransform: "uppercase", letterSpacing: "0.08em", margin: "8px 0 4px", paddingLeft: 2 }}>UI chrome</div>
                  {WORKBENCH_CHROME_KEYS.map((key) => (
                    <ColorCell key={key} colorKey={key} label={CHROME_KEY_LABELS[key]} hex={displayColors[key]} onChange={updateIndColor} isExpanded={expanded === key} onToggle={() => toggleExpand(key)} />
                  ))}
                </div>
              )}
            </div>

            {/* Syntax */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, paddingLeft: 2 }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "#555", textTransform: "uppercase", letterSpacing: "0.1em" }}>Syntax</div>
                <button onClick={toggleSyntaxLinked} style={{
                  display: "flex", alignItems: "center", gap: 4,
                  background: syntaxLinked ? "#1a2a1a" : "#222",
                  border: `1px solid ${syntaxLinked ? "#3a5a3a" : "#333"}`,
                  color: syntaxLinked ? "#8b8" : "#888",
                  padding: "2px 8px", borderRadius: 6, fontSize: 9, fontWeight: 600, cursor: "pointer",
                }}>
                  <svg width="10" height="10" viewBox="0 0 10 10">
                    {syntaxLinked ? (
                      <><circle cx="3" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="7" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /></>
                    ) : (
                      <><circle cx="2.5" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="7.5" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" /></>
                    )}
                  </svg>
                  {syntaxLinked ? "Linked" : "Independent"}
                </button>
              </div>

              {/* Color strip */}
              <div style={{ display: "flex", gap: 3, marginBottom: 8, padding: 4, background: "#151515", borderRadius: 8 }}>
                {SYNTAX_KEYS.map(({ key }) => (
                  <div key={key} style={{ flex: 1, height: 8, borderRadius: 4, background: displayColors[key], cursor: "pointer", outline: expanded === key ? `2px solid ${displayColors[key]}` : "none", outlineOffset: 1 }} onClick={() => toggleExpand(key)} />
                ))}
              </div>

              {/* Linked mode: global lightness slider */}
              {syntaxLinked && (
                <div style={{
                  background: "#1a1a1a", borderRadius: 10, border: "1px solid #2a2a2a",
                  padding: "10px 12px", marginBottom: 8,
                }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: "#ccc", marginBottom: 8 }}>
                    Lightness Offset
                    <span style={{
                      marginLeft: 8, fontFamily: "monospace", fontSize: 9,
                      color: syntaxBaseL === 0 ? "#444" : syntaxBaseL > 0 ? "#8b8" : "#b88",
                    }}>
                      {syntaxBaseL >= 0 ? "+" : ""}{syntaxBaseL}%
                    </span>
                  </div>

                  {/* Lightness slider with gradient showing all syntax colors shifting */}
                  <div style={{ position: "relative", height: 20, marginBottom: 6 }}>
                    {/* Multi-color gradient track: stack thin bands for each syntax color */}
                    <div style={{ position: "absolute", inset: 0, borderRadius: 10, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                      {SYNTAX_KEYS.map(({ key }) => {
                        const [h, s, l] = hexToHSL(syntaxRefColors[key]);
                        const stops = [-50, -25, 0, 25, 50].map(offset => hslToHex(h, s, clamp(l + offset, 0, 100)));
                        return (
                          <div key={key} style={{
                            flex: 1,
                            background: `linear-gradient(to right, ${stops.join(", ")})`,
                          }} />
                        );
                      })}
                    </div>
                    <div style={{
                      position: "absolute", inset: 0, borderRadius: 10,
                      border: "1px solid rgba(255,255,255,0.08)",
                    }} />
                    <input type="range" min={-50} max={50} value={syntaxBaseL}
                      onChange={e => handleSyntaxBaseL(parseInt(e.target.value))}
                      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", margin: 0 }}
                    />
                    {/* Zero mark */}
                    <div style={{
                      position: "absolute", left: "50%", top: 0, bottom: 0,
                      width: 1, background: "rgba(255,255,255,0.2)",
                    }} />
                    {/* Thumb */}
                    <div style={{
                      position: "absolute",
                      left: `${((syntaxBaseL + 50) / 100) * 100}%`, top: "50%",
                      transform: "translate(-50%, -50%)",
                      width: 14, height: 14, borderRadius: "50%",
                      background: "#fff", border: "2px solid #333",
                      boxShadow: "0 0 6px rgba(0,0,0,0.5)", pointerEvents: "none",
                    }} />
                  </div>

                  {/* Preview swatches showing before → after */}
                  <div style={{ display: "flex", gap: 4 }}>
                    {SYNTAX_KEYS.map(({ key, label }) => {
                      const refHex = syntaxRefColors[key];
                      const effHex = effectiveSyntax[key];
                      return (
                        <div key={key} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                          <div style={{ display: "flex", gap: 1 }}>
                            <div style={{ width: 10, height: 10, borderRadius: 3, background: refHex, opacity: 0.4 }} />
                            <div style={{ width: 10, height: 10, borderRadius: 3, background: effHex }} />
                          </div>
                          <span style={{ fontSize: 7, color: "#555", textAlign: "center" }}>{label.slice(0, 4)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Individual color cells */}
              <div style={{ display: "grid", gridTemplateColumns: view === "matrix" ? "repeat(auto-fill, minmax(240px, 1fr))" : "1fr", gap: 6 }}>
                {SYNTAX_KEYS.map(({ key, label }) => (
                  <ColorCell key={key} colorKey={key} label={label} hex={displayColors[key]}
                    onChange={syntaxLinked ? () => {} : updateSyntaxColor}
                    isExpanded={expanded === key} onToggle={() => toggleExpand(key)} />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Preview / Export */}
        {(showPreview || showExport) && (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
            {showExport ? (
              <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 12px", background: "#1a1a1a", borderBottom: "1px solid #222" }}>
                  <span style={{ fontSize: 12, color: "#888" }}>color-theme.json</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button onClick={handleCopy} style={{
                      background: copied ? "#2d7d46" : "#333", color: "#fff",
                      border: "none", borderRadius: 6, padding: "3px 10px", fontSize: 10, cursor: "pointer",
                    }}>{copied ? "Copied!" : "Copy JSON"}</button>
                    <button onClick={handleDownloadVSIX} style={{
                      background: colors.accent, color: getContrastColor(colors.accent),
                      border: "none", borderRadius: 6, padding: "3px 10px", fontSize: 10, fontWeight: 700, cursor: "pointer",
                    }}>Download .vsix</button>
                  </div>
                </div>
                <pre style={{
                  flex: 1, margin: 0, padding: 12, fontSize: 10, lineHeight: 1.5,
                  fontFamily: "'SF Mono', 'Fira Code', monospace",
                  color: colors.fg, background: colors.bg,
                  overflow: "auto", whiteSpace: "pre-wrap",
                }}>{exportStr}</pre>
                <div style={{
                  padding: "10px 14px", borderTop: "1px solid #222", background: "#151515",
                  fontSize: 10, color: "#777", lineHeight: 1.7,
                }}>
                  <div style={{ fontWeight: 700, color: "#aaa", marginBottom: 4 }}>Install in VS Code</div>
                  <div>1. Click <strong style={{ color: "#ccc" }}>Download .vsix</strong> above</div>
                  <div>2. Open VS Code → <code style={{ background: "#222", padding: "1px 5px", borderRadius: 3 }}>Cmd+Shift+P</code> → "Extensions: Install from VSIX…"</div>
                  <div>3. Select the downloaded <code style={{ background: "#222", padding: "1px 5px", borderRadius: 3 }}>.vsix</code> file</div>
                  <div>4. <code style={{ background: "#222", padding: "1px 5px", borderRadius: 3 }}>Cmd+Shift+P</code> → "Preferences: Color Theme" → select <strong style={{ color: "#ccc" }}>{themeName}</strong></div>
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, display: "flex", overflow: "hidden", fontFamily: "'SF Mono', 'Fira Code', monospace", fontSize: 13 }}>
                <div style={{ width: 36, background: displayColors.activityBar, display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 8, gap: 12, flexShrink: 0 }}>
                  {["☐", "⊞", "⌥", "△"].map((icon, i) => (
                    <div key={i} style={{ width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center", color: i === 0 ? displayColors.activityIcon : displayColors.activityIconInactive, fontSize: 14, borderLeft: i === 0 ? `2px solid ${displayColors.activityBarActive}` : "2px solid transparent" }}>{icon}</div>
                  ))}
                </div>
                <div style={{ width: 150, background: displayColors.sidebar, padding: "6px 0", flexShrink: 0, borderRight: `1px solid ${adjustLightness(displayColors.sidebar, -5)}` }}>
                  <div style={{ padding: "3px 10px", fontSize: 9, color: adjustLightness(displayColors.fg, -30), textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 4 }}>Explorer</div>
                  {[
                    { name: "src", indent: 0, isFolder: true },
                    { name: "components", indent: 1, isFolder: true },
                    { name: "Button.tsx", indent: 2 },
                    { name: "theme.ts", indent: 1, active: true },
                    { name: "index.tsx", indent: 1 },
                    { name: "package.json", indent: 0 },
                  ].map((item, i) => (
                    <div key={i} style={{
                      padding: "2px 10px", paddingLeft: 10 + item.indent * 12, fontSize: 11,
                      color: item.active ? displayColors.listActiveFg : adjustLightness(displayColors.fg, -20),
                      background: item.active ? displayColors.listActiveBg : "transparent",
                    }}>
                      <span style={{ marginRight: 3, fontSize: 8, opacity: 0.5 }}>{item.isFolder ? "▾" : " "}</span>{item.name}
                    </div>
                  ))}
                </div>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <div style={{ display: "flex", background: displayColors.sidebar, borderBottom: `1px solid ${adjustLightness(displayColors.sidebar, -5)}` }}>
                    <div style={{ padding: "5px 12px", fontSize: 11, background: displayColors.bg, color: displayColors.fg, borderBottom: `2px solid ${displayColors.accent}` }}>theme.ts</div>
                    <div style={{ padding: "5px 12px", fontSize: 11, color: adjustLightness(displayColors.fg, -30) }}>index.tsx</div>
                  </div>
                  <div style={{ flex: 1, background: displayColors.bg, padding: "6px 0", overflowY: "auto" }}>
                    {SAMPLE_CODE.map((line, i) => {
                      const inBlockSelect = i >= 9 && i <= 11;
                      const rowBg = inBlockSelect
                        ? hexWithAlpha(displayColors.selectionBg, "40")
                        : i === 5
                          ? activeLineColor
                          : "transparent";
                      return (
                      <div key={i} style={{ display: "flex", minHeight: 19, lineHeight: "19px", background: rowBg, boxShadow: inBlockSelect ? `inset 2px 0 0 0 ${hexWithAlpha(displayColors.selectionHighlight, "aa")}` : "none" }}>
                        <span style={{ width: 38, textAlign: "right", paddingRight: 10, color: i === 5 ? displayColors.lineNumberActive : displayColors.lineNumber, fontSize: 11, userSelect: "none", flexShrink: 0 }}>{i + 1}</span>
                        <span style={{ color: scopeToColor(line.scope), fontStyle: line.scope === "comment" ? "italic" : "normal", fontSize: 12 }}>{line.text || "\u00A0"}</span>
                      </div>
                    );})}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "2px 8px", background: displayColors.activityBar, color: displayColors.statusBarFg, fontSize: 10 }}>
                    <div style={{ display: "flex", gap: 10 }}>
                      <span style={{ background: displayColors.accent, color: getContrastColor(displayColors.accent), padding: "0 5px", borderRadius: 2 }}>◇ main</span>
                      <span>0 errors</span>
                    </div>
                    <div style={{ display: "flex", gap: 10 }}>
                      <span>TypeScript</span><span>UTF-8</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
