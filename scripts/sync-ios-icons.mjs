#!/usr/bin/env node
/**
 * `tauri ios init` writes Tauri's placeholder AppIcon set. Copy the generated
 * icons into the Xcode asset catalog after init, like sync-android-icons.mjs.
 */
import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src-tauri", "icons", "ios");
const dest = join(root, "src-tauri", "gen", "apple", "Assets.xcassets", "AppIcon.appiconset");
if (!existsSync(dest)) {
  console.log("[icons] skipped: generated iOS project not found");
  process.exit(0);
}
let copied = 0;
for (const file of readdirSync(src)) {
  if (file.endsWith(".png")) {
    copyFileSync(join(src, file), join(dest, file));
    copied++;
  }
}
console.log(`[icons] iOS AppIcon synced (${copied} files)`);
