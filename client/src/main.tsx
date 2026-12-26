import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Register service worker in production builds only so it never interferes with Vite HMR.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.getRegistration("/sw.js").then((existing) => {
      if (!existing) return navigator.serviceWorker.register("/sw.js");
      return undefined;
    }).catch(() => {});
  });
}
