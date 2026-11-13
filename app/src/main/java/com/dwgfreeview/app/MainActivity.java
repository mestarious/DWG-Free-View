package com.dwgfreeview.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {

    private static final int REQ_PICK_DRAWING = 7001;

    private WebView webView;

    /* ── JavaScript ↔ Android bridge ── */
    public class AndroidBridge {

        /** Exit the app */
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::finishAffinity);
        }

        /** Save a PNG (base64) of the current CAD view to the phone's Pictures folder. */
        @JavascriptInterface
        public void saveImage(final String base64Png, final String name) {
            new Thread(() -> {
                String msg;
                try {
                    byte[] data = Base64.decode(base64Png, Base64.DEFAULT);
                    String fn = (name == null || name.isEmpty() ? "drawing"
                        : name.replaceAll("[^A-Za-z0-9._-]", "_")) + "_" + System.currentTimeMillis() + ".png";
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        android.content.ContentValues cv = new android.content.ContentValues();
                        cv.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, fn);
                        cv.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png");
                        cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/DWGFreeView");
                        Uri u = getContentResolver().insert(
                            android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        if (u == null) throw new java.io.IOException("insert failed");
                        try (java.io.OutputStream os = getContentResolver().openOutputStream(u)) {
                            if (os == null) throw new java.io.IOException("no stream");
                            os.write(data);
                        }
                        msg = "Image saved to Pictures/DWGFreeView";
                    } else {
                        File f = new File(getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES), fn);
                        try (FileOutputStream os = new FileOutputStream(f)) { os.write(data); }
                        msg = "Image saved to " + f.getAbsolutePath();
                    }
                } catch (Exception e) {
                    msg = "Could not save the image.";
                }
                final String m = msg;
                runOnUiThread(() -> webView.evaluateJavascript("toast(" + JSONObject.quote(m) + ");", null));
            }).start();
        }

        /** Let the user pick a DWG / DXF drawing. */
        @JavascriptInterface
        public void pickDrawing() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    // No EXTRA_MIME_TYPES filter — many providers report DWG/DXF as
                    // application/octet-stream or omit a type entirely, which would hide
                    // them from a filtered picker. We sniff the real type by extension
                    // ourselves in processDrawing().
                    i.setType("*/*");
                    startActivityForResult(i, REQ_PICK_DRAWING);
                } catch (Exception e) {
                    webView.evaluateJavascript(
                        "onDrawingError('No file picker app is available on this device.');", null);
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_DRAWING) return;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        new Thread(() -> processDrawing(uri, false)).start();
    }

    /* ── "Open with" hand-off: a DWG/DXF opened from a file manager, WhatsApp, e-mail… ── */
    private volatile boolean pageReady = false;
    private Uri pendingViewUri = null;

    private static Uri viewUri(Intent i) {
        return (i != null && Intent.ACTION_VIEW.equals(i.getAction())) ? i.getData() : null;
    }

    private void openViewUri(Uri uri) {
        if (uri == null) return;
        if (!pageReady) { pendingViewUri = uri; return; }
        new Thread(() -> processDrawing(uri, true)).start();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openViewUri(viewUri(intent));
    }

    /** Identify a drawing with no usable file name by its first bytes. */
    private String sniffCadExt(Uri uri) {
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            if (is == null) return "";
            byte[] b = new byte[64];
            int n = is.read(b);
            if (n < 4) return "";
            String head = new String(b, 0, n, java.nio.charset.StandardCharsets.ISO_8859_1);
            if (head.startsWith("AC1")) return "dwg";
            if (head.startsWith("AutoCAD Binary DXF")) return "dxf";
            String t = head.trim();
            if (t.startsWith("0") && t.contains("SECTION")) return "dxf";
            if (t.startsWith("999")) return "dxf";
        } catch (Exception ignored) {}
        return "";
    }

    private void processDrawing(Uri uri, boolean external) {
        String fileName = queryFileName(uri);
        if (fileName == null) fileName = uri.getLastPathSegment();
        String ext = "";
        if (fileName != null) {
            int dot = fileName.lastIndexOf('.');
            if (dot >= 0) ext = fileName.substring(dot + 1).toLowerCase(java.util.Locale.US);
        }
        if (!"dwg".equals(ext) && !"dxf".equals(ext)) {
            String sniffed = sniffCadExt(uri);
            if (!sniffed.isEmpty()) ext = sniffed;
        }

        // DWG / DXF are parsed and drawn offline inside the WebView (LibreDWG wasm /
        // dxf-parser). Hand the bytes over by caching the file and letting the page
        // fetch it from the virtual https://appassets.cce/picked/<token> origin —
        // far cheaper than pushing megabytes of base64 through evaluateJavascript.
        if ("dwg".equals(ext) || "dxf".equals(ext)) {
            cacheCadFile(uri, fileName == null ? "" : fileName, ext, external);
            return;
        }

        final String msg = "Unsupported file type" +
            (ext.isEmpty() ? "" : " (." + ext + ")") +
            ". DWG Free View opens AutoCAD DWG and DXF drawings.";
        runOnUiThread(() -> webView.evaluateJavascript(
            "onDrawingError(" + JSONObject.quote(msg) + ");", null));
    }

    private static final String CAD_HOST = "appassets.cce";
    private static final long CAD_MAX_BYTES = 40L * 1024 * 1024;
    private volatile String cadToken = null;
    private volatile File cadFile = null;

    /** Copy a picked DWG/DXF into the app cache and tell the page it can fetch it. */
    private void cacheCadFile(Uri uri, String fileName, String ext, boolean external) {
        File dir = getCacheDir();
        File[] old = dir.listFiles((d, n) -> n.startsWith("cad_"));
        if (old != null) for (File f : old) f.delete();
        String token = Long.toHexString(System.nanoTime()) +
            Integer.toHexString(new java.security.SecureRandom().nextInt());
        File out = new File(dir, "cad_" + token + "." + ext);
        long size = 0;
        try (InputStream is = getContentResolver().openInputStream(uri);
             FileOutputStream os = new FileOutputStream(out)) {
            if (is == null) throw new java.io.IOException("no stream");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
                size += n;
                if (size > CAD_MAX_BYTES) break;
                os.write(buf, 0, n);
            }
        } catch (Exception e) {
            out.delete();
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDrawingError('Could not read that CAD file.');", null));
            return;
        }
        if (size > CAD_MAX_BYTES) {
            out.delete();
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDrawingError('That drawing is larger than 40 MB. Purge unused blocks/xrefs " +
                "in your CAD software or export just the sheet you need, then try again.');", null));
            return;
        }
        cadFile = out;
        cadToken = token;
        final String js = "onCadFileReady(" + JSONObject.quote(token) + "," +
            JSONObject.quote(fileName) + "," + JSONObject.quote(ext) + "," + size + "," + external + ");";
        runOnUiThread(() -> webView.evaluateJavascript(js, null));
    }

    /**
     * Virtual origin https://appassets.cce/ for the CAD viewer:
     *   /www/<path>      → bundled asset (wasm, scripts) with a proper MIME type + CORS,
     *   /picked/<token>  → the DWG/DXF the user just picked.
     * The page itself stays on file:// with file-URL access locked down.
     */
    private WebResourceResponse interceptCad(Uri u) {
        if (u == null || !"https".equals(u.getScheme()) || !CAD_HOST.equals(u.getHost())) return null;
        String path = u.getPath() == null ? "" : u.getPath();
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "no-store");
        try {
            if (path.startsWith("/www/") && !path.contains("..")) {
                String asset = path.substring(1);
                String mime = asset.endsWith(".wasm") ? "application/wasm"
                    : asset.endsWith(".js") ? "text/javascript"
                    : asset.endsWith(".css") ? "text/css" : "application/octet-stream";
                return new WebResourceResponse(mime, null, 200, "OK", headers,
                    getAssets().open(asset));
            }
            if (path.startsWith("/picked/")) {
                String tok = path.substring(8);
                File f = cadFile;
                if (f != null && tok.equals(cadToken) && f.exists()) {
                    return new WebResourceResponse("application/octet-stream", null, 200, "OK",
                        headers, new FileInputStream(f));
                }
            }
        } catch (Exception ignored) {}
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers,
            new java.io.ByteArrayInputStream(new byte[0]));
    }

    private String queryFileName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return c.getString(idx);
            }
        } catch (Exception ignored) {}
        return null;
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        /* Root layout */
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#070D1C"));
        webView = new WebView(this);
        // Paint the WebView dark from the very first frame so there is no white
        // flash before the HTML (and its own splash) renders.
        webView.setBackgroundColor(Color.parseColor("#070D1C"));
        root.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        setContentView(root);

        // Edge-to-edge display (API 30+); API 35 enforces it for apps targeting 35.
        // setDecorFitsSystemWindows(false) lets content draw behind system bars;
        // the insets listener then re-applies padding so nothing is obscured.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(
                        android.view.WindowInsets.Type.systemBars());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }

        /* WebView settings */
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            s.setSafeBrowsingEnabled(true);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        WebView.setWebContentsDebuggingEnabled(false);

        webView.addJavascriptInterface(new AndroidBridge(), "Android");

        // WebView shows NO UI for window.alert()/confirm()/prompt() unless the host
        // supplies a WebChromeClient — without this they silently do nothing.
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.cancel())
                    .setCancelable(false)
                    .show();
                return true;
            }
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                    .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .setCancelable(false)
                    .show();
                return true;
            }
            @Override
            public boolean onJsPrompt(WebView view, String url, String message,
                                       String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                int pad = (int) (20 * getResources().getDisplayMetrics().density);
                FrameLayout wrap = new FrameLayout(MainActivity.this);
                wrap.setPadding(pad, pad / 2, pad, 0);
                wrap.addView(input);
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setView(wrap)
                    .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm(input.getText().toString()))
                    .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .setCancelable(false)
                    .show();
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String url = req.getUrl().toString();
                return !url.startsWith("file://") && !url.startsWith("about:");
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                WebResourceResponse r = interceptCad(req.getUrl());
                return r != null ? r : super.shouldInterceptRequest(view, req);
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                if (url == null || !url.startsWith("file:///android_asset/")) return;
                pageReady = true;
                Uri u = pendingViewUri;
                pendingViewUri = null;
                openViewUri(u);
            }
            // Only a failed main document is fatal; subresource errors are ignored.
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        android.webkit.WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    onReceivedError(view, error.getErrorCode(),
                        String.valueOf(error.getDescription()), request.getUrl().toString());
                }
            }
            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode,
                                        String description, String failingUrl) {
                runOnUiThread(() -> {
                    view.loadData(
                        "<html><body style='font-family:sans-serif;padding:32px;" +
                        "background:#070d1c;color:#dceeff;text-align:center'>" +
                        "<div style='margin-top:60px'>" +
                        "<div style='font-size:48px'>⚠</div>" +
                        "<h2 style='color:#f05252;margin:16px 0 8px'>Unable to load</h2>" +
                        "<p style='color:#6988b0'>DWG Free View could not start.</p>" +
                        "<p style='color:#6988b0;font-size:13px;margin-top:16px'>" +
                        "Please close and reopen the app.<br>" +
                        "If the issue persists, reinstall from the Play Store.</p>" +
                        "</div></body></html>",
                        "text/html", "UTF-8");
                });
            }
        });

        /* Predictive back — Android 13+ */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBackPress);
        }

        if (savedInstanceState == null) pendingViewUri = viewUri(getIntent());
        webView.loadUrl("file:///android_asset/www/index.html");
    }

    private void handleBackPress() {
        if (webView != null)
            webView.evaluateJavascript("handleNativeBack();", null);
    }

    @Override
    @SuppressWarnings("MissingSuperCall")
    public void onBackPressed() { handleBackPress(); }

    @Override protected void onResume()  { super.onResume();  if (webView!=null) webView.onResume(); }
    @Override protected void onPause()   { if (webView!=null) webView.onPause(); super.onPause(); }
    @Override public void onLowMemory() { super.onLowMemory(); if (webView!=null) webView.freeMemory(); }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading(); webView.clearHistory();
            webView.removeAllViews(); webView.destroy(); webView = null;
        }
        super.onDestroy();
    }
}
