import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import ThemeStudio from "./ThemeStudio.jsx";
import "./index.css";

/** Cursor host provides window.storage; use localStorage in the browser. */
if (typeof window !== "undefined" && !window.storage) {
  window.storage = {
    async set(key, value) {
      localStorage.setItem(key, value);
    },
    async get(key) {
      const value = localStorage.getItem(key);
      return value !== null ? { value } : null;
    },
  };
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ThemeStudio />
  </StrictMode>
);
