import { createCollection } from "token-beam";

/** Collection + token name must stay in sync with packages/vscode-theme-beam/src/extension.ts */
export const THEME_BEAM_COLLECTION = "vscode-theme-studio";
export const THEME_BEAM_TOKEN_NAME = "vscodeThemeJson";

export function buildThemeBeamPayload(themeJSON) {
  return createCollection(THEME_BEAM_COLLECTION, [
    { name: THEME_BEAM_TOKEN_NAME, value: JSON.stringify(themeJSON), type: "string" },
  ]);
}
