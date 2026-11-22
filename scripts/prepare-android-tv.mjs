#!/usr/bin/env node
/**
 * Make the generated Android project launchable from Android TV.
 * Run after `tauri android init` and before `tauri android build`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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

function findFile(directory, name) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    } else if (entry === name) {
      return path;
    }
  }
  return null;
}
const javaRoot = join(root, "src-tauri", "gen", "android", "app", "src", "main", "java");
const activity = findFile(javaRoot, "MainActivity.kt");
if (activity) {
  let source = readFileSync(activity, "utf8");
  if (!source.includes("onWebViewCreate")) {
    if (!source.includes("import android.webkit.WebView")) {
      source = source.replace(/(package\s+[^\n]+\n)/, "$1\nimport android.view.View\nimport android.view.ViewGroup\nimport android.webkit.WebView\n");
    }
    source = source.replace(
      /(super\.onCreate\(savedInstanceState\))/,
      `$1\n    window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY`,
    );
    const override = `
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.settings.useWideViewPort = true
    webView.settings.loadWithOverviewMode = true
    webView.settings.setSupportZoom(false)
    webView.layoutParams = ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT,
    )
    webView.requestLayout()
  }
`;
    const end = source.lastIndexOf("}");
    source = source.slice(0, end) + override + source.slice(end);
    writeFileSync(activity, source);
    console.log("[android-tv] MainActivity WebView fill patched");
  }
}

const res = join(root, "src-tauri", "gen", "android", "app", "src", "main", "res", "drawable-nodpi");
mkdirSync(res, { recursive: true });
copyFileSync(join(root, "src-tauri", "icons", "android-tv-banner.png"), join(res, "tv_banner.png"));
console.log("[android-tv] manifest and banner patched");
