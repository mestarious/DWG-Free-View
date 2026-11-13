package com.dwgfreeview.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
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
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

public class MainActivity extends Activity {

    private static final int REQ_PICK_DRAWING = 7001;
    private static final int REQ_PICK_PHOTO   = 7002;
    private static final int DW_MAX_PAGES = 15;
    private static final int DW_MAX_DIM   = 1700;

    private WebView webView;
    private WebView printWebView;

    /* ── JavaScript ↔ Android bridge ── */
    public class AndroidBridge {

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::finishAffinity);
        }

        @JavascriptInterface
        public void sendFeedback(final String fromEmail, final String message) {
            new Thread(() -> {
                boolean success = false;
                try {
                    java.net.URL url = new java.net.URL(
                        "https://formsubmit.co/ajax/civilenguzairahmad@gmail.com");
                    java.net.HttpURLConnection conn =
                        (java.net.HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json");
                    conn.setRequestProperty("Accept", "application/json");
                    conn.setRequestProperty("Referer", "https://dwgfreeview.app/");
                    conn.setRequestProperty("Origin", "https://dwgfreeview.app");
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(10000);
                    conn.setDoOutput(true);

                    String safeEmail = fromEmail.replace("\"", "'");
                    String safeMsg   = message.replace("\"", "'").replace("\n", "\\n");
                    String json = "{\"email\":\"" + safeEmail + "\","
                                + "\"message\":\"" + safeMsg + "\","
                                + "\"_subject\":\"DWG Free View App Feedback\","
                                + "\"_captcha\":\"false\"}";
                    byte[] data = json.getBytes("UTF-8");
                    conn.setRequestProperty("Content-Length", String.valueOf(data.length));
                    conn.getOutputStream().write(data);

                    int code = conn.getResponseCode();
                    java.io.InputStream is = (code >= 200 && code < 400)
                        ? conn.getInputStream() : conn.getErrorStream();
                    StringBuilder body = new StringBuilder();
                    if (is != null) {
                        java.io.BufferedReader br = new java.io.BufferedReader(
                            new java.io.InputStreamReader(is, "UTF-8"));
                        String line;
                        while ((line = br.readLine()) != null) body.append(line);
                        br.close();
                    }
                    success = (code == 200) && body.toString().contains("\"success\":\"true\"");
                    conn.disconnect();
                } catch (Exception ignored) {}

                final boolean result = success;
                runOnUiThread(() -> webView.evaluateJavascript(
                    result ? "feedbackSent();" : "feedbackFailed();", null));
            }).start();
        }

        @JavascriptInterface
        public void shareText(final String text) {
            runOnUiThread(() -> {
                Intent s = new Intent(Intent.ACTION_SEND);
                s.setType("text/plain");
                s.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(s, "Share"));
            });
        }

        @JavascriptInterface
        public void exportPdf(final String html, final String name) {
            runOnUiThread(() -> {
                final String jobName =
                    (name == null || name.trim().isEmpty()) ? "Document" : name.trim();
                printWebView = new WebView(MainActivity.this);
                printWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager pm = (PrintManager)
                            getSystemService(Context.PRINT_SERVICE);
                        if (pm != null) {
                            PrintDocumentAdapter adapter =
                                view.createPrintDocumentAdapter(jobName);
                            pm.print(jobName, adapter, new PrintAttributes.Builder().build());
                        }
                    }
                });
                printWebView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            });
        }

        @JavascriptInterface
        public void pickPhoto() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("image/*");
                    startActivityForResult(i, REQ_PICK_PHOTO);
                } catch (Exception e) {
                    webView.evaluateJavascript(
                        "onDiaryPhotoError('No photo picker app is available on this device.');", null);
                }
            });
        }

        @JavascriptInterface
        public void pickDrawing() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    startActivityForResult(i, REQ_PICK_DRAWING);
                } catch (Exception e) {
                    webView.evaluateJavascript(
                        "onDrawingError('No file picker app is available on this device.');", null);
                }
            });
        }

        @JavascriptInterface
        public void analyzeDrawing(final String apiKey, final String base64Image, final String mediaType) {
            new Thread(() -> {
                try {
                    if (apiKey == null || apiKey.trim().isEmpty()) {
                        postAiError("No Anthropic API key set — add one at the top of this screen first.");
                        return;
                    }
                    String resultText = callClaudeVision(apiKey.trim(), base64Image, mediaType);
                    final String js = "onAiTakeoffResult(" + JSONObject.quote(resultText) + ");";
                    runOnUiThread(() -> webView.evaluateJavascript(js, null));
                } catch (Exception e) {
                    postAiError(e.getMessage() == null ? e.toString() : e.getMessage());
                }
            }).start();
        }

        private void postAiError(String msg) {
            final String js = "onAiTakeoffError(" + JSONObject.quote(msg) + ");";
            runOnUiThread(() -> webView.evaluateJavascript(js, null));
        }
    }

    private String callClaudeVision(String apiKey, String base64Image, String mediaType) throws Exception {
        final String prompt =
            "You are analysing a civil/structural engineering drawing (plan, section, or detail). " +
            "Identify every distinct structural or earthwork element that has a calculable volume " +
            "(footings, slabs, columns, beams, walls, excavation/fill zones, pavement/asphalt layers, " +
            "masonry, etc). For each element you can confidently identify WITH usable dimensions shown " +
            "on the drawing, extract: a short label (use the drawing's own tag/mark if shown, e.g. " +
            "'F1', 'C2', 'Slab S1'), its material/work type, the closest matching shape, the dimensions " +
            "as annotated (assume metres unless the drawing clearly states another unit, and convert), " +
            "and the quantity of identical/repeated elements if a schedule or repeated tag specifies it.\n\n" +
            "Respond with ONLY a JSON array (no markdown fences, no commentary, no surrounding text) " +
            "where each item has exactly these fields:\n" +
            "{\"label\":string, \"material\": one of [\"concrete\",\"excavation\",\"fill\",\"gsb\"," +
            "\"asphalt\",\"masonry\",\"other\"], \"shape\": one of [\"slab\",\"circfoot\",\"column\"," +
            "\"colcirc\",\"beam\",\"wall\"], \"L\": number-or-null (metres, length; null for circular " +
            "shapes), \"W\": number-or-null (metres, width; null for circular shapes), \"D\": number-or-" +
            "null (metres, diameter; only for circular shapes), \"T_mm\": number-or-null (millimetres — " +
            "thickness/depth/height as applicable), \"qty\": integer (default 1), \"note\": short string " +
            "describing where on the drawing you read this from.\n\n" +
            "If you cannot find any elements with usable dimensions, respond with an empty JSON array []. " +
            "Do not guess dimensions that are not actually shown on the drawing.";

        JSONObject imageSource = new JSONObject();
        imageSource.put("type", "base64");
        imageSource.put("media_type", mediaType == null ? "image/jpeg" : mediaType);
        imageSource.put("data", base64Image);
        JSONObject imageBlock = new JSONObject();
        imageBlock.put("type", "image");
        imageBlock.put("source", imageSource);
        JSONObject textBlock = new JSONObject();
        textBlock.put("type", "text");
        textBlock.put("text", prompt);
        JSONArray content = new JSONArray();
        content.put(imageBlock);
        content.put(textBlock);
        JSONObject message = new JSONObject();
        message.put("role", "user");
        message.put("content", content);
        JSONArray messages = new JSONArray();
        messages.put(message);

        JSONObject body = new JSONObject();
        body.put("model", "claude-sonnet-4-6");
        body.put("max_tokens", 4096);
        body.put("messages", messages);

        java.net.URL url = new java.net.URL("https://api.anthropic.com/v1/messages");
        java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
        conn.setRequestMethod("POST");
        conn.setRequestProperty("x-api-key", apiKey);
        conn.setRequestProperty("anthropic-version", "2023-06-01");
        conn.setRequestProperty("content-type", "application/json");
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(60000);
        conn.setDoOutput(true);
        byte[] data = body.toString().getBytes("UTF-8");
        conn.setRequestProperty("Content-Length", String.valueOf(data.length));
        conn.getOutputStream().write(data);

        int code = conn.getResponseCode();
        java.io.InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder respBody = new StringBuilder();
        if (is != null) {
            java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is, "UTF-8"));
            String line;
            while ((line = br.readLine()) != null) respBody.append(line);
            br.close();
        }
        conn.disconnect();

        if (code == 401) throw new IllegalStateException("Invalid Anthropic API key (401 Unauthorized).");
        if (code == 429) throw new IllegalStateException("Rate-limited by the Anthropic API (429) — try again shortly.");
        if (code < 200 || code >= 300) {
            String detail = respBody.toString();
            try {
                JSONObject errObj = new JSONObject(detail);
                if (errObj.has("error")) detail = errObj.getJSONObject("error").optString("message", detail);
            } catch (Exception ignored) {}
            throw new IllegalStateException("Anthropic API error (HTTP " + code + "): " + detail);
        }

        JSONObject respJson = new JSONObject(respBody.toString());
        JSONArray contentArr = respJson.getJSONArray("content");
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < contentArr.length(); i++) {
            JSONObject block = contentArr.getJSONObject(i);
            if ("text".equals(block.optString("type"))) text.append(block.optString("text"));
        }
        return text.toString();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_DRAWING && requestCode != REQ_PICK_PHOTO) return;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        if (requestCode == REQ_PICK_PHOTO) {
            new Thread(() -> processPhoto(uri)).start();
        } else {
            new Thread(() -> processDrawing(uri)).start();
        }
    }

    private void processPhoto(Uri uri) {
        try {
            JSONArray pages = renderImagePage(uri);
            final String b64 = pages.getString(0);
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDiaryPhotoLoaded(" + JSONObject.quote(b64) + ");", null));
        } catch (Exception e) {
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDiaryPhotoError('Could not open that photo.');", null));
        }
    }

    private void processDrawing(Uri uri) {
        String fileName = queryFileName(uri);
        String ext = "";
        if (fileName != null) {
            int dot = fileName.lastIndexOf('.');
            if (dot >= 0) ext = fileName.substring(dot + 1).toLowerCase(java.util.Locale.US);
        }

        if ("dwg".equals(ext)) {
            final String fn = fileName == null ? "" : fileName;
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDwgUnsupported(" + JSONObject.quote(fn) + ");", null));
            return;
        }

        try {
            String mime = getContentResolver().getType(uri);
            boolean isPdf = "pdf".equals(ext) || (mime != null && mime.contains("pdf"));
            boolean isImage = !isPdf && (
                "jpg".equals(ext) || "jpeg".equals(ext) || "png".equals(ext) ||
                "bmp".equals(ext) || "webp".equals(ext) || "gif".equals(ext) ||
                (mime != null && mime.startsWith("image/")));
            if (!isPdf && !isImage) {
                final String msg = "Unsupported file type" +
                    (ext.isEmpty() ? "" : " (." + ext + ")") +
                    ". Open a PDF or an image (JPG/PNG) drawing, or export your DWG/DXF " +
                    "file as a PDF or image from your CAD software first.";
                runOnUiThread(() -> webView.evaluateJavascript(
                    "onDrawingError(" + JSONObject.quote(msg) + ");", null));
                return;
            }
            JSONArray pages = isPdf ? renderPdfPages(uri) : renderImagePage(uri);
            final String fn = fileName == null ? "" : fileName;
            final String js = "onDrawingLoaded(" + pages.toString() + ","
                + JSONObject.quote(fn) + ");";
            runOnUiThread(() -> webView.evaluateJavascript(js, null));
        } catch (Exception e) {
            final String msg = "Could not open that file. " +
                "Try a clearer image or a standard PDF export of the drawing.";
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDrawingError(" + JSONObject.quote(msg) + ");", null));
        }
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

    private JSONArray renderImagePage(Uri uri) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(is, null, bounds);
        }
        int sample = 1;
        int longest = Math.max(bounds.outWidth, bounds.outHeight);
        while (longest / (sample * 2) >= DW_MAX_DIM) sample *= 2;

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bmp;
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            bmp = BitmapFactory.decodeStream(is, null, opts);
        }
        if (bmp == null) throw new IllegalStateException("Unsupported image");
        bmp = capBitmap(bmp);

        JSONArray pages = new JSONArray();
        pages.put(bitmapToBase64(bmp));
        bmp.recycle();
        return pages;
    }

    private JSONArray renderPdfPages(Uri uri) throws Exception {
        File temp = new File(getCacheDir(), "dw_" + System.currentTimeMillis() + ".pdf");
        try (InputStream is = getContentResolver().openInputStream(uri);
             FileOutputStream os = new FileOutputStream(temp)) {
            if (is == null) throw new IllegalStateException("Cannot read file");
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
        }

        JSONArray pages = new JSONArray();
        try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(
                temp, ParcelFileDescriptor.MODE_READ_ONLY);
             PdfRenderer renderer = new PdfRenderer(pfd)) {
            int count = Math.min(renderer.getPageCount(), DW_MAX_PAGES);
            for (int i = 0; i < count; i++) {
                try (PdfRenderer.Page page = renderer.openPage(i)) {
                    float scale = Math.min(3f, (float) DW_MAX_DIM /
                        Math.max(page.getWidth(), page.getHeight()));
                    int w = Math.max(1, Math.round(page.getWidth() * scale));
                    int h = Math.max(1, Math.round(page.getHeight() * scale));
                    Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    new Canvas(bmp).drawColor(Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    pages.put(bitmapToBase64(bmp));
                    bmp.recycle();
                }
            }
        } finally {
            temp.delete();
        }
        if (pages.length() == 0) throw new IllegalStateException("Empty PDF");
        return pages;
    }

    private Bitmap capBitmap(Bitmap bmp) {
        int w = bmp.getWidth(), h = bmp.getHeight();
        int longest = Math.max(w, h);
        if (longest <= DW_MAX_DIM) return bmp;
        float scale = (float) DW_MAX_DIM / longest;
        Bitmap scaled = Bitmap.createScaledBitmap(
            bmp, Math.round(w * scale), Math.round(h * scale), true);
        bmp.recycle();
        return scaled;
    }

    private String bitmapToBase64(Bitmap bmp) {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 87, bos);
        return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#070D1C"));
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#070D1C"));
        root.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        setContentView(root);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(
                        android.view.WindowInsets.Type.systemBars());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }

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
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode,
                                        String description, String failingUrl) {
                runOnUiThread(() -> {
                    view.loadData(
                        "<html><body style='font-family:sans-serif;padding:32px;" +
                        "background:#070d1c;color:#dceeff;text-align:center'>" +
                        "<div style='margin-top:60px'>" +
                        "<div style='font-size:48px'>⚠</div>" +
                        "<h2 style='color:#f59e0b;margin:16px 0 8px'>Unable to load</h2>" +
                        "<p style='color:#6988b0'>DWG Free View could not start.</p>" +
                        "<p style='color:#6988b0;font-size:13px;margin-top:16px'>" +
                        "Please close and reopen the app.<br>" +
                        "If the issue persists, reinstall from the Play Store.</p>" +
                        "</div></body></html>",
                        "text/html", "UTF-8");
                });
            }
        });

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBackPress);
        }

        webView.loadUrl("file:///android_asset/www/index.html");

        ReminderScheduler.createChannel(this);
        ReminderScheduler.scheduleAll(this);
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
