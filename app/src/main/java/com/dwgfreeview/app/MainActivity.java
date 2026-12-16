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
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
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
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends Activity {

    private static final int REQ_PICK_DRAWING = 7001;
    private static final int REQ_PICK_FILE = 7002;
    private static final String HOME_URL = "file:///android_asset/www/index.html";
    private static final String ASSET_HOST = "appassets.cce";
    private static final long MAX_FILE_BYTES = 40L * 1024 * 1024;
    private static final String SUPPORT_EMAIL = "supportdecipline360@gmail.com";

    private final AtomicInteger openRequest = new AtomicInteger();
    private volatile PickedFile pickedFile;
    private WebView webView;
    private PdfDocuments documents;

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
                    if (data.length == 0) throw new java.io.IOException("Empty image");
                    String stem = name == null ? "" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                    if (stem.isEmpty() || stem.startsWith(".")) stem = "drawing" + stem;
                    String filename = stem.substring(0, Math.min(110, stem.length())) + "_" + System.currentTimeMillis() + ".png";
                    msg = "Image saved to " + saveCadImage(data, filename);
                } catch (Exception e) {
                    msg = "Could not save the image.";
                }
                final String m = msg;
                runOnUiThread(() -> evaluatePage("toast(" + JSONObject.quote(m) + ");"));
            }).start();
        }

        @JavascriptInterface
        public void pickDrawing() { showWorkspacePicker(REQ_PICK_DRAWING); }

        @JavascriptInterface
        public void pickFile() { showWorkspacePicker(REQ_PICK_FILE); }

        /** Review Gate — 5 stars: Play in-app review, falling back to the store listing. */
        @JavascriptInterface
        public void requestReview() {
            runOnUiThread(() -> {
                try {
                    com.google.android.play.core.review.ReviewManager manager =
                        com.google.android.play.core.review.ReviewManagerFactory.create(MainActivity.this);
                    manager.requestReviewFlow().addOnCompleteListener(task -> {
                        if (!task.isSuccessful()) { openPlayStore(); return; }
                        long start = System.currentTimeMillis();
                        manager.launchReviewFlow(MainActivity.this, task.getResult())
                            .addOnCompleteListener(flow -> {
                                // Play never reports if the card showed; a <1.5s return means it declined (quota).
                                if (System.currentTimeMillis() - start < 1500) openPlayStore();
                            });
                    });
                } catch (Exception e) {
                    openPlayStore();
                }
            });
        }

        /** Review Gate — 1-4 stars: open the email app with the rating and device details filled in. */
        @JavascriptInterface
        public void sendFeedback(final int rating, final String message) {
            runOnUiThread(() -> {
                String version;
                try { version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
                catch (Exception e) { version = "?"; }
                String body = (message == null || message.trim().isEmpty() ? "(no message)" : message)
                    + "\n\n---\nRating: " + rating + "/5"
                    + "\nApp version: " + version
                    + "\nPhone: " + Build.MODEL + ", Android " + Build.VERSION.RELEASE;
                String subject = getString(R.string.app_name) + " feedback (" + rating
                    + (rating == 1 ? " star)" : " stars)");
                try {
                    Intent i = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"));
                    i.putExtra(Intent.EXTRA_EMAIL, new String[]{ SUPPORT_EMAIL });
                    i.putExtra(Intent.EXTRA_SUBJECT, subject);
                    i.putExtra(Intent.EXTRA_TEXT, body);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Exception ignored) {}  // fail silently if no email app
            });
        }
    }

    private void openPlayStore() {
        runOnUiThread(() -> {
            String pkg = getPackageName();
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg));
                i.setPackage("com.android.vending");  // force Google Play, not an OEM store (Infinix/Tecno)
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception e) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW,
                        Uri.parse("https://play.google.com/store/apps/details?id=" + pkg))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {}
            }
        });
    }

    private String saveCadImage(byte[] bytes, String filename) throws java.io.IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            android.content.ContentValues values = new android.content.ContentValues();
            values.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, filename);
            values.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png");
            values.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/DWGFreeView");
            values.put(android.provider.MediaStore.Images.Media.IS_PENDING, 1);
            Uri image = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (image == null) throw new java.io.IOException("Could not create image");
            boolean saved = false;
            try {
                try (java.io.OutputStream output = getContentResolver().openOutputStream(image)) {
                    if (output == null) throw new java.io.IOException("Could not open image");
                    output.write(bytes);
                }
                values.clear();
                values.put(android.provider.MediaStore.Images.Media.IS_PENDING, 0);
                saved = getContentResolver().update(image, values, null, null) > 0;
                if (!saved) throw new java.io.IOException("Could not publish image");
                return "Pictures/DWGFreeView";
            } finally {
                if (!saved) getContentResolver().delete(image, null, null);
            }
        }
        File directory = getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES);
        if (directory == null) directory = new File(getFilesDir(), "Pictures");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new java.io.IOException("Could not create Pictures folder");
        File target = new File(directory, filename);
        File temp = File.createTempFile("cad-image-", ".png", directory);
        try {
            try (FileOutputStream output = new FileOutputStream(temp)) { output.write(bytes); }
            if (!temp.renameTo(target)) throw new java.io.IOException("Could not save image");
            return target.getAbsolutePath();
        } finally {
            temp.delete();
        }
    }

    private void showWorkspacePicker(int requestCode) {
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                if (requestCode == REQ_PICK_DRAWING) {
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/acad", "application/x-acad",
                        "application/autocad_dwg", "application/x-autocad",
                        "application/dwg", "application/x-dwg",
                        "application/dxf", "application/x-dxf",
                        "image/vnd.dwg", "image/x-dwg",
                        "image/vnd.dxf", "image/x-dxf",
                        "drawing/x-dwg", "drawing/dwg",
                        "application/octet-stream"
                    });
                } else {
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/acad", "application/x-acad",
                        "application/autocad_dwg", "application/x-autocad",
                        "application/dwg", "application/x-dwg",
                        "application/dxf", "application/x-dxf",
                        "image/vnd.dwg", "image/x-dwg",
                        "image/vnd.dxf", "image/x-dxf",
                        "drawing/x-dwg", "drawing/dwg",
                        "application/octet-stream",
                        "application/pdf"
                    });
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    intent.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI,
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI);
                }
                startActivityForResult(intent, requestCode);
            } catch (Exception e) {
                evaluatePage("onDrawingError('No file picker app is available on this device.');");
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PdfDocuments.REQ_FILE_CHOOSER) {
            documents.finishFileChooser(resultCode, data);
        } else if (requestCode == PdfDocuments.REQ_ALL_FILES) {
            documents.finishDocPerm();
        } else if ((requestCode == REQ_PICK_DRAWING || requestCode == REQ_PICK_FILE)
                && resultCode == RESULT_OK && data != null && data.getData() != null) {
            openFile(data.getData(), requestCode == REQ_PICK_DRAWING);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == PdfDocuments.REQ_PERM_CAMERA) documents.finishCameraPermission();
        else if (requestCode == PdfDocuments.REQ_PERM_STORAGE) documents.finishDocPerm();
    }

    /* Open-with intents can arrive before the WebView has finished loading. */
    private boolean pageReady;
    private Uri pendingViewUri;

    private static Uri viewUri(Intent intent) {
        Uri uri = intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
        return uri != null && ("content".equals(uri.getScheme()) || "file".equals(uri.getScheme())) ? uri : null;
    }

    private void openViewUri(Uri uri) {
        if (uri == null) return;
        if (!pageReady) { pendingViewUri = uri; return; }
        openFile(uri, false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openViewUri(viewUri(intent));
    }

    private void openFile(Uri uri, boolean drawingsOnly) {
        int request = openRequest.incrementAndGet();
        new Thread(() -> processFile(uri, drawingsOnly, request)).start();
    }

    private String sniffFileExt(Uri uri) {
        try (InputStream stream = getContentResolver().openInputStream(uri)) {
            if (stream == null) return "";
            byte[] buf = new byte[1024];
            int count = 0;
            while (count < buf.length) {
                int n = stream.read(buf, count, buf.length - count);
                if (n <= 0) break;
                count += n;
            }
            String head = new String(buf, 0, count, java.nio.charset.StandardCharsets.ISO_8859_1);
            if (head.startsWith("AC1")) return "dwg";
            if (head.startsWith("AutoCAD Binary DXF")) return "dxf";
            String text = head.trim();
            if ((text.startsWith("0") && text.contains("SECTION")) || text.startsWith("999")) return "dxf";
            if (head.contains("%PDF-")) return "pdf";
        } catch (Exception ignored) {}
        return "";
    }

    private void processFile(Uri uri, boolean drawingsOnly, int request) {
        String name = queryFileName(uri);
        if (name == null) name = uri.getLastPathSegment();
        String ext = PdfDocuments.extOf(name);
        if (!"dwg".equals(ext) && !"dxf".equals(ext) && !"pdf".equals(ext)) {
            ext = sniffFileExt(uri);
            if (ext.isEmpty()) {
                try {
                    if ("application/pdf".equals(getContentResolver().getType(uri))) ext = "pdf";
                } catch (Exception ignored) {}
            }
        }
        if ("dwg".equals(ext) || "dxf".equals(ext) || (!drawingsOnly && "pdf".equals(ext))) {
            if (name == null || name.trim().isEmpty()) name = "file." + ext;
            else if ("pdf".equals(ext) && !"pdf".equals(PdfDocuments.extOf(name))) name += ".pdf";
            cacheFile(uri, name, ext, request);
        } else {
            showFileError(request, drawingsOnly ? "Choose a DWG or DXF drawing." : "Choose a DWG, DXF, or PDF file.");
        }
    }

    private void showFileError(int request, String message) {
        runOnUiThread(() -> {
            if (request == openRequest.get()) evaluatePage("onDrawingError(" + JSONObject.quote(message) + ");");
        });
    }

    private static final class PickedFile {
        final File file;
        final String token;

        PickedFile(File file) {
            this.file = file;
            this.token = file.getName();
        }
    }

    /** Pass bounded file contents through the virtual origin instead of through the JS bridge. */
    private void cacheFile(Uri uri, String name, String ext, int request) {
        File out = null;
        try (InputStream stream = getContentResolver().openInputStream(uri)) {
            if (stream == null) throw new java.io.IOException("No input stream");
            out = File.createTempFile("picked_", "." + ext, getCacheDir());
            try (FileOutputStream output = new FileOutputStream(out)) {
                byte[] buffer = new byte[64 * 1024];
                long size = 0;
                int n;
                while (request == openRequest.get() && (n = stream.read(buffer)) > 0) {
                    size += n;
                    if (size > MAX_FILE_BYTES) {
                        showFileError(request, "This file is larger than 40 MB.");
                        break;
                    }
                    output.write(buffer, 0, n);
                }
                if (size > MAX_FILE_BYTES) return;
            }
            if (request == openRequest.get()) {
                PickedFile result = new PickedFile(out);
                String callback = "pdf".equals(ext) ? "onPdfFileReady" : "onCadFileReady";
                String js = callback + "(" + JSONObject.quote(result.token) + "," +
                    JSONObject.quote(name) + "," + JSONObject.quote(ext) + ");";
                runOnUiThread(() -> {
                    if (request != openRequest.get() || webView == null) { result.file.delete(); return; }
                    PickedFile previous = pickedFile;
                    pickedFile = result;
                    if (previous != null) previous.file.delete();
                    evaluatePage(js);
                });
                out = null;
            }
        } catch (Exception e) {
            showFileError(request, "Could not read that file.");
        } finally {
            if (out != null) out.delete();
        }
    }

    private WebResourceResponse interceptAsset(Uri uri) {
        if (uri == null || !"https".equals(uri.getScheme()) || !ASSET_HOST.equals(uri.getHost())) return null;
        String path = uri.getPath() == null ? "" : uri.getPath();
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "null"); // the bundled file:// page
        headers.put("Cache-Control", "no-store");
        try {
            if (path.startsWith("/www/") && !path.contains("..")) {
                String asset = path.substring(1);
                String mime = asset.endsWith(".wasm") ? "application/wasm"
                    : asset.endsWith(".js") ? "text/javascript"
                    : asset.endsWith(".css") ? "text/css" : "application/octet-stream";
                return new WebResourceResponse(mime, null, 200, "OK", headers, getAssets().open(asset));
            }
            if ("/doc".equals(path)) {
                WebResourceResponse response = documents.readDocument(uri, headers);
                if (response != null) return response;
            }
            if (path.startsWith("/picked/")) {
                PickedFile picked = pickedFile;
                if (picked != null && path.substring(8).equals(picked.token)) {
                    return new WebResourceResponse("application/octet-stream", null, 200, "OK",
                        headers, new FileInputStream(picked.file));
                }
            }
        } catch (Exception ignored) {}
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers,
            new java.io.ByteArrayInputStream(new byte[0]));
    }

    void evaluatePage(String js) {
        if (webView != null) webView.evaluateJavascript(js, null);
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

    private static boolean cacheSwept;

    /** Temp copies of picked files and unfinished PDF saves are normally deleted when done,
        but are left behind if Android kills the app first. On the first start of a new
        process no screen can still be using one, so delete them then. */
    private void sweepTempFiles() {
        if (cacheSwept) return;
        cacheSwept = true;
        File[] files = getCacheDir().listFiles();
        if (files == null) return;
        for (File f : files) {
            String n = f.getName();
            if (f.isFile() && (n.startsWith("picked_") || n.startsWith("docw_"))) f.delete();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        sweepTempFiles();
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

        // Full screen (API 30+): hide status + nav bars (swipe from an edge shows them briefly).
        // Pad only for the camera cutout and the keyboard, so nothing is hidden behind them.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            hideSystemBars();
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets cut = insets.getInsets(
                        android.view.WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(
                        android.view.WindowInsets.Type.ime());
                v.setPadding(cut.left, cut.top, cut.right, Math.max(cut.bottom, ime.bottom));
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

        documents = new PdfDocuments(this);
        webView.addJavascriptInterface(new AndroidBridge(), "Android");
        webView.addJavascriptInterface(documents, "PdfAndroid");

        // WebView shows NO UI for window.alert()/confirm()/prompt() unless the host
        // supplies a WebChromeClient — without this they silently do nothing.
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                return documents.showDocChooser(cb, params);
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> documents.requestCamera(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                documents.cancelCamera(request);
            }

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
                return !HOME_URL.equals(url);
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                WebResourceResponse r = interceptAsset(req.getUrl());
                return r != null ? r : super.shouldInterceptRequest(view, req);
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                if (!HOME_URL.equals(url)) return;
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
        webView.loadUrl(HOME_URL);
    }

    private void handleBackPress() {
        if (webView != null)
            webView.evaluateJavascript("handleNativeBack();", null);
    }

    @Override
    @SuppressWarnings("MissingSuperCall")
    public void onBackPressed() { handleBackPress(); }

    // shortcut: API 24-29 keep visible system bars (legacy immersive breaks adjustResize for the keyboard).
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        android.view.WindowInsetsController c = getWindow().getInsetsController();
        if (c == null) return;
        c.hide(android.view.WindowInsets.Type.systemBars());
        c.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    // Bars come back after the file picker, email app or Play review card; hide them again.
    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override protected void onResume()  { super.onResume();  if (webView!=null) webView.onResume(); }
    @Override protected void onPause()   { if (webView!=null) webView.onPause(); super.onPause(); }
    @Override public void onLowMemory() { super.onLowMemory(); if (webView!=null) webView.freeMemory(); }

    @Override
    protected void onDestroy() {
        openRequest.incrementAndGet();
        PickedFile picked = pickedFile;
        pickedFile = null;
        if (picked != null) picked.file.delete();
        if (documents != null) documents.destroy();
        if (webView != null) {
            webView.stopLoading(); webView.clearHistory();
            webView.removeAllViews(); webView.destroy(); webView = null;
        }
        super.onDestroy();
    }
}
