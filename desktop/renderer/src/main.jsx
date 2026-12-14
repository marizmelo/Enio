// globals.css is deliberately NOT imported here. Tailwind v4 compiles it in a
// separate step (see build.mjs) because esbuild cannot resolve
// `@import "tailwindcss"`; index.html links the compiled file directly.
import { mount } from "@/mount";

mount();
