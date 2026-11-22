#!/usr/bin/env node
/**
 * Make the generated Android project launchable from Android TV.
 * Run after `tauri android init` and before `tauri android build`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "src-tauri", "gen", "android", "app", "src", "main", "AndroidManifest.xml");
if (!existsSync(manifest)) {
  console.log("[android-tv] skipped: generated Android project not found");
  process.exit(0);
}
let xml = readFileSync(manifest, "utf8");
if (!xml.includes('android.software.leanback')) {
  xml = xml.replace(/(<manifest\b[^>]*>)/, `$1\n    <uses-feature android:name="android.software.leanback" android:required="false"/>\n    <uses-feature android:name="android.hardware.touchscreen" android:required="false"/>\n    <supports-screens android:smallScreens="true" android:normalScreens="true" android:largeScreens="true" android:xlargeScreens="true" android:anyDensity="true"/>`);
}
if (!xml.includes('android:resizeableActivity=')) {
  xml = xml.replace(/<activity\b/, '<activity android:resizeableActivity="false" android:screenOrientation="landscape"');
}
if (!xml.includes('android:banner=')) {
  xml = xml.replace(/<application\b/, '<application\n        android:banner="@drawable/tv_banner"');
}
if (!xml.includes('android.intent.category.LEANBACK_LAUNCHER')) {
  if (xml.includes('android.intent.category.LAUNCHER')) {
    xml = xml.replace(/(<category\s+android:name="android\.intent\.category\.LAUNCHER"\s*\/>)/, `$1\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>`);
  } else {
    xml = xml.replace(/<\/activity>/, `  <intent-filter>\n                <action android:name="android.intent.action.MAIN"/>\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>\n            </intent-filter>\n        </activity>`);
  }
}
writeFileSync(manifest, xml);
const res = join(root, "src-tauri", "gen", "android", "app", "src", "main", "res", "drawable-nodpi");
mkdirSync(res, { recursive: true });
copyFileSync(join(root, "src-tauri", "icons", "android-tv-banner.png"), join(res, "tv_banner.png"));
console.log("[android-tv] manifest and banner patched");
