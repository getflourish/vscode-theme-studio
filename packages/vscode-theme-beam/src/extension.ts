import * as vscode from "vscode";
import {
  TargetSession,
  normalizeSessionToken,
  DEFAULT_SYNC_SERVER_URL,
} from "token-beam";

/** Must match src/tokenBeamPayload.js in the web app */
const THEME_TOKEN_NAME = "vscodeThemeJson";
const CLIENT_TYPE = "vscode-theme-beam";

let target: TargetSession | null = null;
let baselineWorkbench: Record<string, unknown> | undefined;
let baselineEditorToken: unknown | undefined;

interface IncomingTheme {
  name?: string;
  type?: string;
  colors: Record<string, string>;
  tokenColors?: unknown[];
}

function extractThemeFromPayload(payload: unknown): IncomingTheme | null {
  if (!payload || typeof payload !== "object") return null;
  const collections = (payload as { collections?: unknown[] }).collections;
  if (!Array.isArray(collections)) return null;
  for (const col of collections) {
    const modes = (col as { modes?: unknown[] }).modes;
    if (!Array.isArray(modes)) continue;
    for (const mode of modes) {
      const tokens = (mode as { tokens?: unknown[] }).tokens;
      if (!Array.isArray(tokens)) continue;
      for (const tok of tokens) {
        const t = tok as { name?: string; type?: string; value?: unknown };
        if (
          t.name === THEME_TOKEN_NAME &&
          t.type === "string" &&
          typeof t.value === "string"
        ) {
          try {
            const parsed = JSON.parse(t.value) as Record<string, unknown>;
            if (
              parsed &&
              typeof parsed.colors === "object" &&
              parsed.colors !== null
            ) {
              return parsed as IncomingTheme;
            }
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

async function applyTheme(theme: IncomingTheme): Promise<void> {
  if (baselineWorkbench === undefined) {
    const wb = vscode.workspace.getConfiguration("workbench");
    const ed = vscode.workspace.getConfiguration("editor");
    baselineWorkbench =
      (wb.get("colorCustomizations") as Record<string, unknown>) ?? {};
    baselineEditorToken = ed.get("tokenColorCustomizations") ?? {};
  }

  const wb = vscode.workspace.getConfiguration("workbench");
  const ed = vscode.workspace.getConfiguration("editor");

  await wb.update(
    "colorCustomizations",
    theme.colors,
    vscode.ConfigurationTarget.Global
  );

  const rules = Array.isArray(theme.tokenColors) ? theme.tokenColors : [];
  await ed.update(
    "tokenColorCustomizations",
    rules.length ? { textMateRules: rules } : {},
    vscode.ConfigurationTarget.Global
  );
}

function restoreBaseline(): void {
  if (baselineWorkbench === undefined) return;
  const wb = vscode.workspace.getConfiguration("workbench");
  const ed = vscode.workspace.getConfiguration("editor");
  void wb.update(
    "colorCustomizations",
    baselineWorkbench,
    vscode.ConfigurationTarget.Global
  );
  void ed.update(
    "tokenColorCustomizations",
    baselineEditorToken ?? {},
    vscode.ConfigurationTarget.Global
  );
  baselineWorkbench = undefined;
  baselineEditorToken = undefined;
}

function stopSession(keepBaseline: boolean): void {
  if (target) {
    target.disconnect();
    target = null;
  }
  if (!keepBaseline) {
    restoreBaseline();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("themeBeam.connect", async () => {
      const input = await vscode.window.showInputBox({
        title: "Token Beam",
        prompt: "Paste the beam://… session token from Theme Studio (Live sync).",
        placeHolder: "beam://…",
        ignoreFocusOut: true,
      });
      if (input == null || input.trim() === "") return;

      const token = normalizeSessionToken(input.trim());
      if (!token) {
        void vscode.window.showErrorMessage("Theme Beam: invalid session token.");
        return;
      }

      stopSession(false);

      const session = new TargetSession({
        serverUrl: DEFAULT_SYNC_SERVER_URL,
        clientType: CLIENT_TYPE,
        sessionToken: token,
        origin: "VS Code",
      });

      session.on("sync", ({ payload }) => {
        const theme = extractThemeFromPayload(payload);
        if (!theme) return;
        void applyTheme(theme).catch((err: unknown) => {
          void vscode.window.showErrorMessage(
            `Theme Beam: could not apply theme — ${err instanceof Error ? err.message : String(err)}`
          );
        });
      });

      session.on("error", ({ message }) => {
        void vscode.window.showErrorMessage(`Theme Beam: ${message}`);
      });

      session.on("disconnected", () => {
        target = null;
      });

      target = session;

      try {
        await session.connect();
        void vscode.window.showInformationMessage(
          "Theme Beam connected. Syncing when Theme Studio sends updates."
        );
      } catch (e) {
        target = null;
        void vscode.window.showErrorMessage(
          `Theme Beam: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("themeBeam.disconnect", () => {
      stopSession(false);
      void vscode.window.showInformationMessage("Theme Beam disconnected.");
    })
  );

  context.subscriptions.push({
    dispose: () => stopSession(false),
  });
}

export function deactivate(): void {
  stopSession(false);
}
