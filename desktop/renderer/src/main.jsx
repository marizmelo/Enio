// globals.css is deliberately NOT imported here. Tailwind v4 compiles it in a
// separate step (see build.mjs) because esbuild cannot resolve
// `@import "tailwindcss"`; index.html links the compiled file directly.
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { AutomationsWindow, IS_AUTOMATIONS_WINDOW } from "@/components/AutomationsWindow";

// One page, two windows: the main process opens this file a second time
// with "#automations" for the editor's own window (desktop/main.js).
createRoot(document.getElementById("root")).render(IS_AUTOMATIONS_WINDOW ? <AutomationsWindow /> : <App />);
