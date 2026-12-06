#!/usr/bin/env -S node --no-warnings
// From a clone (src/ present), Node >= 22.18 runs the TypeScript sources directly. The published package ships
// only compiled dist/, because Node does not strip types under node_modules.
import { existsSync } from "node:fs";
const src = new URL("../src/cli.ts", import.meta.url);
await import(existsSync(src) ? src.href : new URL("../dist/cli.js", import.meta.url).href);
