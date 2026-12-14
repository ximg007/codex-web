import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import ErrorBoundary from "./components/ErrorBoundary";
import App from "./App";
import { loadMagpieSync } from "./lib/magpie-sync";
import "./index.css";

// Runtime Magpie catalog + default model from 配置 → Magpie 模型同步; the bundled snapshot covers failures.
void loadMagpieSync();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
