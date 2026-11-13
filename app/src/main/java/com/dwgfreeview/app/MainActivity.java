package com.dwgfreeview.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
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
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {

    private static final int REQ_PICK_DRAWING = 7001;
    private static final int REQ_PICK_PHOTO   = 7002;
    private static final int REQ_PERM_MIC     = 8001;   // RECORD_AUDIO for the Sound Level Meter
    private static final int REQ_PERM_LOC     = 8002;   // location for GPS Distance
    private static final int REQ_PERM_CAMERA  = 8003;   // CAMERA for the Height Estimator
    private static final int DW_MAX_PAGES = 15;     // cap pages rendered from a multi-page PDF
    private static final int DW_MAX_DIM   = 1700;   // longest edge, px — keeps base64 payload reasonable

    private WebView webView;
    private WebView printWebView;   // kept alive while a print job renders

    // Web permission requests held while we ask the OS for the matching runtime permission.
    private PermissionRequest pendingMicRequest;
    private PermissionRequest pendingCamRequest;
    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;

    /* ── JavaScript ↔ Android bridge ── */
    public class AndroidBridge {

        /** Exit the app */
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::finishAffinity);
        }

        /**
         * Launch Google Play's native in-app review card. If the flow can't run
         * (sideloaded build, review quota reached, Play Services missing), fall
         * back to opening the Play Store listing so the user can still rate.
         */
        @JavascriptInterface
        public void requestReview() {
            runOnUiThread(() -> {
                try {
                    final ReviewManager manager = ReviewManagerFactory.create(MainActivity.this);
                    manager.requestReviewFlow().addOnCompleteListener(task -> {
                        if (task.isSuccessful()) {
                            try {
                                manager.launchReviewFlow(MainActivity.this, task.getResult())
                                       .addOnCompleteListener(flow -> {});
                            } catch (Throwable t) {
                                launchPlayStore();
                            }
                        } else {
                            launchPlayStore();
                        }
                    });
                } catch (Throwable t) {
                    launchPlayStore();
                }
            });
        }

        /** Open this app's Play Store listing (direct "rate us" fallback). */
        @JavascriptInterface
        public void openPlayStore() {
            runOnUiThread(MainActivity.this::launchPlayStore);
        }

        /** Open the device's privacy/backup settings so the user can enable Google backup. */
        @JavascriptInterface
        public void openBackupSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_PRIVACY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(Settings.ACTION_SETTINGS)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    } catch (Exception ignored) {}
                }
            });
        }

        /** Send feedback via native HTTP — bypasses WebView CORS from file:// origin */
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
                    // FormSubmit rejects requests with no Referer/Origin ("open through a
                    // web server") — supply a stable origin so the POST is accepted.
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

                    // FormSubmit always returns HTTP 200 — the real outcome is in the
                    // JSON body ("success":"true"/"false"). Read it before reporting.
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

        /** Share plain text via the Android share sheet. */
        @JavascriptInterface
        public void shareText(final String text) {
            runOnUiThread(() -> {
                Intent s = new Intent(Intent.ACTION_SEND);
                s.setType("text/plain");
                s.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(s, "Share estimate"));
            });
        }

        /** Render HTML to a print/PDF job (user gets the system "Save as PDF" dialog). */
        @JavascriptInterface
        public void exportPdf(final String html, final String name) {
            runOnUiThread(() -> {
                final String jobName =
                    (name == null || name.trim().isEmpty()) ? "Estimate" : name.trim();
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
                        cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/CivilEstimator");
                        Uri u = getContentResolver().insert(
                            android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        if (u == null) throw new java.io.IOException("insert failed");
                        try (java.io.OutputStream os = getContentResolver().openOutputStream(u)) {
                            if (os == null) throw new java.io.IOException("no stream");
                            os.write(data);
                        }
                        msg = "Image saved to Pictures/CivilEstimator";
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

        /** Let the user pick a single photo (e.g. from the camera app or gallery) for the Site Diary. */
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

        /** Let the user pick a drawing (image or PDF) for the Concrete Take-off screen. */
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

        /**
         * Send the currently-viewed drawing page to the Claude API (vision) and ask it to
         * identify take-off elements + dimensions. Runs on a background thread; result/error
         * is delivered back to JS via onAiTakeoffResult()/onAiTakeoffError().
         */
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

    /** Calls Anthropic's Messages API with an image and returns the assistant's raw text reply. */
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

    /* ── Drawing import (Concrete Take-off feature) ── */

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_DRAWING && requestCode != REQ_PICK_PHOTO) return;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        if (requestCode == REQ_PICK_PHOTO) {
            new Thread(() -> processPhoto(uri)).start();
        } else {
            new Thread(() -> processDrawing(uri, false)).start();
        }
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

    /** Open the Play Store listing for this app (market:// then https fallback). */
    private void launchPlayStore() {
        final String pkg = getPackageName();
        try {
            startActivity(new Intent(Intent.ACTION_VIEW,
                Uri.parse("market://details?id=" + pkg))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=" + pkg))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {}
        }
    }

    /** True on API < 23 (permissions granted at install), else checks the runtime grant. */
    private boolean hasRuntimePermission(String perm) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    /** Completes a WebView mic/location request once the OS runtime prompt is answered. */
    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERM_MIC) {
            boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingMicRequest != null) {
                if (granted) pendingMicRequest.grant(
                    new String[]{ PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                else pendingMicRequest.deny();
                pendingMicRequest = null;
            }
        } else if (requestCode == REQ_PERM_CAMERA) {
            boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingCamRequest != null) {
                if (granted) pendingCamRequest.grant(
                    new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                else pendingCamRequest.deny();
                pendingCamRequest = null;
            }
        } else if (requestCode == REQ_PERM_LOC) {
            boolean granted = false;
            for (int g : grantResults) if (g == PackageManager.PERMISSION_GRANTED) granted = true;
            if (pendingGeoCallback != null) {
                pendingGeoCallback.invoke(pendingGeoOrigin, granted, false);
                pendingGeoCallback = null;
                pendingGeoOrigin = null;
            }
        }
    }

    /** Downscale a picked photo and hand it back to the Site Diary as a base64 JPEG. */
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
                    ". Open a DWG, DXF, PDF or image (JPG/PNG) drawing.";
                runOnUiThread(() -> webView.evaluateJavascript(
                    "onDrawingError(" + JSONObject.quote(msg) + ");", null));
                return;
            }
            JSONArray pages = isPdf ? renderPdfPages(uri) : renderImagePage(uri);
            final String fn = fileName == null ? "" : fileName;
            final String js = (external ? "try{dismissSplash();}catch(e){}openDrawTakeoff();" : "")
                + "onDrawingLoaded(" + pages.toString() + ","
                + JSONObject.quote(fn) + ");";
            runOnUiThread(() -> webView.evaluateJavascript(js, null));
        } catch (Exception e) {
            final String msg = "Could not open that file. " +
                "Try a clearer image or a standard PDF export of the drawing.";
            runOnUiThread(() -> webView.evaluateJavascript(
                "onDrawingError(" + JSONObject.quote(msg) + ");", null));
        }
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

    /** Decode a picked image, downscale to a sane max dimension, return as a 1-element JSON array of base64 JPEG. */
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

    /** Rasterise up to DW_MAX_PAGES pages of a PDF into base64 JPEGs. */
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
        // Let the GPS Distance instrument use the HTML5 Geolocation API. The actual
        // grant is gated by onGeolocationPermissionsShowPrompt + the OS runtime prompt.
        s.setGeolocationEnabled(true);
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

        // WebView shows NO UI at all for window.alert()/confirm()/prompt() unless the
        // host supplies a WebChromeClient — without this, every prompt() call (used by
        // SOLVE, CALC, d/dx, the BoQ "Add Custom Item" dialog, etc.) silently returns
        // null with no dialog ever appearing on screen.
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

            // getUserMedia gate. A WebView denies getUserMedia by default unless the
            // host grants the web request here — and that web grant only works if the
            // app also holds the matching runtime permission, so we request that from
            // the OS first when it is missing. Audio = Sound Level Meter (mic);
            // Video = Height Estimator (camera clinometer sighting).
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean wantsAudio = false, wantsVideo = false;
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsAudio = true;
                        else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsVideo = true;
                    }
                    // The two in-page tools each ask for a single resource; handle video first.
                    if (wantsVideo) {
                        if (hasRuntimePermission(Manifest.permission.CAMERA)) {
                            request.grant(new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            pendingCamRequest = request;   // completed in onRequestPermissionsResult
                            requestPermissions(new String[]{ Manifest.permission.CAMERA }, REQ_PERM_CAMERA);
                        } else {
                            request.deny();
                        }
                        return;
                    }
                    if (!wantsAudio) { request.deny(); return; }
                    if (hasRuntimePermission(Manifest.permission.RECORD_AUDIO)) {
                        request.grant(new String[]{ PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        pendingMicRequest = request;   // completed in onRequestPermissionsResult
                        requestPermissions(new String[]{ Manifest.permission.RECORD_AUDIO }, REQ_PERM_MIC);
                    } else {
                        request.deny();
                    }
                });
            }

            // Location (GPS Distance). Same two-step gate: satisfy the OS runtime
            // permission, then hand the grant back to the WebView's geolocation prompt.
            @Override
            public void onGeolocationPermissionsShowPrompt(final String origin,
                    final GeolocationPermissions.Callback callback) {
                if (hasRuntimePermission(Manifest.permission.ACCESS_FINE_LOCATION)
                        || hasRuntimePermission(Manifest.permission.ACCESS_COARSE_LOCATION)) {
                    callback.invoke(origin, true, false);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    pendingGeoCallback = callback;   // completed in onRequestPermissionsResult
                    pendingGeoOrigin = origin;
                    requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    }, REQ_PERM_LOC);
                } else {
                    callback.invoke(origin, false, false);
                }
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
            // A missing GPS map tile or optional asset must never replace the entire app
            // with the fatal startup-error screen. WebView reports subresource errors
            // here on Android 6+; only a failed main document is fatal.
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

        /* Predictive back — Android 13+ */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBackPress);
        }

        if (savedInstanceState == null) pendingViewUri = viewUri(getIntent());
        webView.loadUrl("file:///android_asset/www/index.html");

        /* Daily reminders are not required for the first interactive frame.
         * Move AlarmManager binder calls off the startup UI thread. */
        final Context appContext = getApplicationContext();
        new Thread(() -> {
            try {
                ReminderScheduler.createChannel(appContext);
                ReminderScheduler.scheduleAll(appContext);
            } catch (RuntimeException e) {
                android.util.Log.w("DWG", "Could not schedule daily reminders", e);
            }
        }, "DWG-reminders").start();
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
