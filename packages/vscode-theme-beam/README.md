# Theme Beam

Live-sync a color theme into VS Code from **Theme Studio** (this repo’s web app) or any tool that sends the same Token Beam payload, using the public relay **[Token Beam](https://tokenbeam.dev/)** — no copy-pasting JSON while you tweak colors.

**Marketplace ID:** `digitalstation.vscode-theme-beam`

## Requirements

- VS Code **1.85** or newer (or a compatible fork).
- A **source** app connected to the public relay `wss://tokenbeam.dev` that sends a design-token payload including the string token `vscodeThemeJson` (full VS Code theme JSON with `colors` and `tokenColors`). The official **Theme Studio** web app does this when **Live** is enabled.

## How to use

1. In **Theme Studio**, turn **Live** on and wait for a session token (starts with `beam://`).
2. Click **Copy token** (or copy the token from the UI).
3. In VS Code, open the Command Palette (**⇧⌘P** / **Ctrl+Shift+P**) and run **Theme Beam: Connect with session token…**.
4. Paste the token and confirm.
5. Edit colors in Theme Studio; VS Code updates workbench and syntax colors in near real time.

To stop syncing and put **workbench color customizations** and **editor token color customizations** back to how they were before the first live apply, run **Theme Beam: Disconnect and restore editor colors**.

## Commands

| Command | Description |
|--------|-------------|
| **Theme Beam: Connect with session token…** | Join a Token Beam session as the target and apply incoming themes. |
| **Theme Beam: Disconnect and restore editor colors** | Leave the session and restore previous customization settings. |

## Behavior notes

- The extension applies the incoming theme by updating **global** `workbench.colorCustomizations` and `editor.tokenColorCustomizations` (`textMateRules` from `tokenColors`). Your installed color theme file is not modified.
- The first successful apply snapshots your previous values; **Disconnect** restores that snapshot.
- Token Beam is a free relay; see [tokenbeam.dev](https://tokenbeam.dev/) for privacy, limits, and self-hosting.

## Development

```bash
cd packages/vscode-theme-beam
npm install
npm run compile
```

Press **F5** in VS Code with this folder open to launch an Extension Development Host (default build task runs `npm run compile`).

### Build a `.vsix`

```bash
npm run compile
npx @vscode/vsce@latest package --no-dependencies
```

`--no-dependencies` is correct because the extension is bundled into `out/extension.js`.

## Related repo layout

This package lives inside the **vscode-theme-studio** workspace. The web app’s Token Beam payload is defined in `src/tokenBeamPayload.js` (`vscodeThemeJson` must stay in sync with `THEME_TOKEN_NAME` in `src/extension.ts`).

## License

MIT — see `package.json`.
