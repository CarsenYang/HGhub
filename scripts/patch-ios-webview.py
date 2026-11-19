#!/usr/bin/env python3
"""Keep the generated iOS WKWebView anchored to the full screen.

Wry's WKWebView keeps the default content-inset adjustment and may be laid out
before the key window reaches its final size. On iOS 16 the first launch can
therefore leave a strip of the system background visible below the page until
the app is backgrounded. Patch the generated main.mm (already part of the Xcode
target) to zero the insets and re-anchor the webview after startup.
"""
from pathlib import Path
import sys

files = list(Path("src-tauri/gen/apple").rglob("main.mm"))
if not files:
    sys.exit("patch-ios-webview: main.mm not found; run `tauri ios init` first")
path = files[0]
source = path.read_text()
if "hgFixWebViews" in source:
    print(f"patch-ios-webview: already patched {path}")
    sys.exit(0)

marker = '#include "bindings/bindings.h"'
if marker not in source:
    sys.exit(f"patch-ios-webview: include marker not found in {path}")

helper = r'''
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <dispatch/dispatch.h>

static void hgFixWebViews(UIView *view) {
  if ([view isKindOfClass:[WKWebView class]]) {
    WKWebView *web = (WKWebView *)view;
    web.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    web.scrollView.contentInset = UIEdgeInsetsZero;
    web.scrollView.scrollIndicatorInsets = UIEdgeInsetsZero;
    web.backgroundColor = [UIColor colorWithRed:0.102 green:0.102 blue:0.102 alpha:1.0];
    if (web.superview) web.frame = web.superview.bounds;
    [web setNeedsLayout];
  }
  for (UIView *sub in view.subviews) hgFixWebViews(sub);
}

static void hgFixAllWebViews(void) {
  for (UIWindow *window in UIApplication.sharedApplication.windows) {
    hgFixWebViews(window);
  }
}
'''

source = source.replace(marker, marker + helper, 1)
entry = "int main(int argc, char * argv[]) {"
if entry not in source:
    sys.exit(f"patch-ios-webview: main() not found in {path}")
source = source.replace(entry, entry + r'''
  dispatch_async(dispatch_get_main_queue(), ^{
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.1 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ hgFixAllWebViews(); });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.6 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ hgFixAllWebViews(); });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ hgFixAllWebViews(); });
  });''', 1)
path.write_text(source)
print(f"patch-ios-webview: patched {path}")
