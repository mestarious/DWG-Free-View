package com.dwgfreeview.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/** Android document storage, file picking, camera, sharing and printing for PDF Tools. */
public final class PdfDocuments {
    static final int REQ_ALL_FILES = 7003;
    static final int REQ_FILE_CHOOSER = 7004;
    static final int REQ_PERM_STORAGE = 8004;
    static final int REQ_PERM_CAMERA = 8005;

    private final MainActivity activity;
    private final Map<String, FileOutputStream> docWrites = new HashMap<>();
    private boolean closed;
    private String pendingDocPermCb;
    private ValueCallback<Uri[]> fileChooserCallback;
    private PermissionRequest pendingCamera;

    PdfDocuments(MainActivity activity) {
        this.activity = activity;
    }

    /** "all" when every document on the phone can be listed, else "none". */
    @JavascriptInterface
    public String docPerm() { return hasAllFiles() ? "all" : "none"; }

    @JavascriptInterface
    public void docRequestPerm(final String cb) {
        activity.runOnUiThread(() -> {
            if (pendingDocPermCb != null || hasAllFiles()) {
                docCallback(cb, docPerm());
                return;
            }
            pendingDocPermCb = cb;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Intent i;
                    try {
                        i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                            Uri.parse("package:" + activity.getPackageName()));
                        activity.startActivityForResult(i, REQ_ALL_FILES);
                    } catch (Exception e) {
                        i = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                        activity.startActivityForResult(i, REQ_ALL_FILES);
                    }
                } else {
                    activity.requestPermissions(new String[]{ Manifest.permission.READ_EXTERNAL_STORAGE,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE }, REQ_PERM_STORAGE);
                }
            } catch (Exception e) {
                finishDocPerm();
            }
        });
    }

    /** List every PDF / Word file the app can see → PDFT._cb(cb, "[{path,name,size,mtime,app}]"). */
    @JavascriptInterface
    public void docList(final String cb) {
        new Thread(() -> {
            JSONArray arr = new JSONArray();
            try {
                java.util.HashSet<String> seen = new java.util.HashSet<>();
                scanDocs(docAppDir(), 0, arr, seen, true);
                if (hasAllFiles()) {
                    for (File root : storageRoots()) scanDocs(root, 0, arr, seen, false);
                }
            } catch (Exception ignored) {}
            docCallback(cb, arr.toString());
        }).start();
    }

    private File writeTemp(String token) {
        return new File(activity.getCacheDir(), "docw_" + token);
    }

    @JavascriptInterface
    public synchronized String docWriteBegin() {
        if (closed) return "";
        String token = java.util.UUID.randomUUID().toString();
        try {
            docWrites.put(token, new FileOutputStream(writeTemp(token)));
            return token;
        } catch (IOException e) { return ""; }
    }

    @JavascriptInterface
    public synchronized boolean docWriteChunk(String token, String base64) {
        FileOutputStream output = docWrites.get(token);
        if (output == null) return false;
        try {
            output.write(Base64.decode(base64, Base64.DEFAULT));
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public synchronized void docWriteAbort(String token) {
        FileOutputStream output = docWrites.remove(token);
        if (output == null) return;
        try { output.close(); } catch (IOException ignored) {}
        writeTemp(token).delete();
    }

    /** Replace an existing document or create a new uniquely named output. */
    @JavascriptInterface
    public synchronized String docWriteEnd(String token, String name, String overPath) {
        FileOutputStream output = docWrites.remove(token);
        if (output == null) return docError("This write is no longer active.");
        File tmp = writeTemp(token);
        try {
            output.close();
            String clean = cleanName(name);
            String ext = extOf(clean);
            if ("jpg".equals(ext) || "jpeg".equals(ext) || "png".equals(ext)) return saveDocImage(tmp, clean, ext);
            if (!isDocName(clean)) return docError("Unsupported document format.");
            boolean replace = overPath != null && !overPath.isEmpty();
            File dest = replace ? new File(overPath) : uniqueFile(docOutDir(), clean);
            if (!docAllowed(dest) || (replace && !dest.isFile())) return docError("That file cannot be saved.");
            copyFile(tmp, dest);
            return docJson(dest).toString();
        } catch (Exception e) {
            return docError("Could not save the file.");
        } finally {
            tmp.delete();
        }
    }

    @JavascriptInterface
    public String docRename(String path, String newName) {
        try {
            File f = new File(path);
            if (!docAllowed(f) || !f.isFile()) return docError("File not found.");
            File to = new File(f.getParentFile(), cleanName(newName));
            if (!docAllowed(to) || !extOf(f.getName()).equals(extOf(to.getName())))
                return docError("Keep the original file extension.");
            if (to.exists()) return docError("A file with that name already exists.");
            if (!f.renameTo(to)) return docError("Could not rename the file.");
            return docJson(to).toString();
        } catch (Exception e) { return docError("Could not rename the file."); }
    }

    /** Move a file into the app's recycle bin. */
    @JavascriptInterface
    public String docTrash(String path) {
        try {
            File f = new File(path);
            if (!docAllowed(f) || !f.exists()) return docError("File not found.");
            File to = uniqueFile(docTrashDir(), Long.toHexString(System.currentTimeMillis()) + "_" + f.getName());
            if (!f.renameTo(to)) { copyFile(f, to); if (!f.delete()) { to.delete(); return docError("Could not delete the file."); } }
            return docJson(to).toString();
        } catch (Exception e) { return docError("Could not delete the file."); }
    }

    @JavascriptInterface
    public String docRestore(String trashPath, String origPath) {
        try {
            File f = new File(trashPath);
            if (!f.isFile() || !isInside(f, docTrashDir())) return docError("File not found.");
            File orig = new File(origPath);
            if (!isDocName(orig.getName()) || !extOf(f.getName()).equals(extOf(orig.getName())))
                return docError("Unsupported document format.");
            File dir = orig.getParentFile();
            if (dir == null || !docAllowed(orig) || !(dir.isDirectory() || dir.mkdirs())) dir = docOutDir();
            File to = uniqueFile(dir, orig.getName());
            if (!f.renameTo(to)) {
                copyFile(f, to);
                if (!f.delete()) { to.delete(); return docError("Could not restore the file."); }
            }
            return docJson(to).toString();
        } catch (Exception e) { return docError("Could not restore the file."); }
    }

    @JavascriptInterface
    public boolean docDelete(String path) {
        try {
            File f = new File(path);
            return f.isFile() && isInside(f, docTrashDir()) && f.delete();
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public void docShare(final String pathsJson) {
        activity.runOnUiThread(() -> {
            try {
                JSONArray a = new JSONArray(pathsJson);
                java.util.ArrayList<Uri> uris = new java.util.ArrayList<>();
                String mime = null;
                for (int i = 0; i < a.length(); i++) {
                    String p = a.getString(i);
                    Uri u; String m;
                    if (p.startsWith("content://")) {
                        u = Uri.parse(p);
                        if (!"media".equals(u.getAuthority())) continue;
                        m = activity.getContentResolver().getType(u);
                        if (m == null || !m.startsWith("image/")) continue;
                    } else {
                        File f = new File(p);
                        if (!f.isFile() || (!docAllowed(f) && !isSavedImage(f))) continue;
                        u = DocProvider.share(activity, f);
                        m = DocProvider.mimeOf(f.getName());
                    }
                    uris.add(u);
                    mime = (mime == null || mime.equals(m)) ? m : "*/*";
                }
                if (uris.isEmpty()) return;
                Intent s;
                if (uris.size() == 1) {
                    s = new Intent(Intent.ACTION_SEND);
                    s.putExtra(Intent.EXTRA_STREAM, uris.get(0));
                } else {
                    s = new Intent(Intent.ACTION_SEND_MULTIPLE);
                    s.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                }
                s.setType(mime);
                android.content.ClipData clip = android.content.ClipData.newRawUri("", uris.get(0));
                for (int i = 1; i < uris.size(); i++) clip.addItem(new android.content.ClipData.Item(uris.get(i)));
                s.setClipData(clip);
                s.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(Intent.createChooser(s, "Share file"));
            } catch (Exception e) {
                docToast("Could not share the file.");
            }
        });
    }

    @JavascriptInterface
    public void docOpenWith(final String path) {
        activity.runOnUiThread(() -> {
            try {
                File f = new File(path);
                if (!docAllowed(f) || !f.exists()) return;
                Intent v = new Intent(Intent.ACTION_VIEW);
                v.setDataAndType(DocProvider.share(activity, f), DocProvider.mimeOf(f.getName()));
                v.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(Intent.createChooser(v, "Open with"));
            } catch (Exception e) {
                docToast("No app on this phone can open that file.");
            }
        });
    }

    @JavascriptInterface
    public void docPrint(final String path) {
        activity.runOnUiThread(() -> {
            try {
                final File f = new File(path);
                if (!docAllowed(f) || !f.isFile() || !"pdf".equals(extOf(f.getName()))) return;
                PrintManager pm = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                if (pm == null) { docToast("Printing is not available on this phone."); return; }
                pm.print(f.getName(), new PdfFilePrintAdapter(f), new PrintAttributes.Builder().build());
            } catch (Exception e) {
                docToast("Could not start printing.");
            }
        });
    }

    @JavascriptInterface
    public void docKeepScreen(final boolean on) {
        activity.runOnUiThread(() -> {
            if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    @JavascriptInterface
    public void docOrientation(final String mode) {
        activity.runOnUiThread(() -> activity.setRequestedOrientation("landscape".equals(mode)
            ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            : android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED));
    }


    private boolean hasAllFiles() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return android.os.Environment.isExternalStorageManager();
        return hasRuntimePermission(Manifest.permission.READ_EXTERNAL_STORAGE)
            && hasRuntimePermission(Manifest.permission.WRITE_EXTERNAL_STORAGE);
    }

    void finishDocPerm() {
        String cb = pendingDocPermCb;
        pendingDocPermCb = null;
        if (cb != null) docCallback(cb, hasAllFiles() ? "all" : "none");
    }

    private void docCallback(final String cb, final String payload) {
        activity.runOnUiThread(() -> activity.evaluatePage(
            "window.PDFT&&PDFT._cb(" + JSONObject.quote(cb) + "," + JSONObject.quote(payload) + ");"));
    }

    private void docToast(final String msg) {
        activity.runOnUiThread(() -> activity.evaluatePage(
            "window.PDFT&&PDFT.toast(" + JSONObject.quote(msg) + ");"));
    }

    private static String docError(String msg) {
        try { return new JSONObject().put("error", msg).toString(); } catch (Exception e) { return "{\"error\":\"Error\"}"; }
    }

    static String extOf(String name) {
        int i = name == null ? -1 : name.lastIndexOf('.');
        return i < 0 ? "" : name.substring(i + 1).toLowerCase(java.util.Locale.US);
    }

    private static boolean isDocName(String name) {
        String ext = extOf(name);
        return ext.equals("pdf") || ext.equals("doc") || ext.equals("docx");
    }

    private static String cleanName(String name) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (n.isEmpty() || n.startsWith(".")) n = "file" + n;
        return n.length() > 150 ? n.substring(n.length() - 150) : n;
    }

    /** Private folder that always works (no permission needed). */
    private File docAppDir() {
        File base = activity.getExternalFilesDir(null);
        File d = new File(base != null ? base : activity.getFilesDir(), "Documents");
        d.mkdirs();
        return d;
    }

    /** Where new files go: the shared Documents folder when allowed, else the app's own folder. */
    private File docOutDir() {
        if (hasAllFiles()) {
            File d = new File(android.os.Environment.getExternalStoragePublicDirectory(
                android.os.Environment.DIRECTORY_DOCUMENTS), "DWG Free View");
            if (d.isDirectory() || d.mkdirs()) return d;
        }
        return docAppDir();
    }

    private File docTrashDir() {
        File base = activity.getExternalFilesDir(null);
        File d = new File(base != null ? base : activity.getFilesDir(), ".pdf_trash");
        d.mkdirs();
        return d;
    }

    private java.util.List<File> storageRoots() {
        java.util.ArrayList<File> roots = new java.util.ArrayList<>();
        roots.add(android.os.Environment.getExternalStorageDirectory());
        try {
            for (File f : activity.getExternalFilesDirs(null)) {           // SD cards
                if (f == null) continue;
                String p = f.getAbsolutePath();
                int i = p.indexOf("/Android/");
                if (i <= 0) continue;
                File root = new File(p.substring(0, i));
                boolean dup = false;
                for (File r : roots) if (r.getAbsolutePath().equals(root.getAbsolutePath())) dup = true;
                if (!dup) roots.add(root);
            }
        } catch (Exception ignored) {}
        return roots;
    }

    private static boolean isInside(File file, File directory) throws IOException {
        return file.getCanonicalPath().startsWith(directory.getCanonicalPath() + File.separator);
    }

    /** Only PDF and Word files in the app's Documents folder or granted shared storage. */
    private boolean docAllowed(File file) {
        if (!isDocName(file.getName())) return false;
        try {
            if (isInside(file, docAppDir())) return true;
            if (!hasAllFiles()) return false;
            for (File root : storageRoots()) {
                if (isInside(file, root) && !isInside(file, new File(root, "Android"))) return true;
            }
        } catch (IOException ignored) {}
        return false;
    }

    private File privatePicturesDir() {
        File dir = activity.getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES);
        if (dir == null) dir = new File(activity.getFilesDir(), "Pictures");
        dir.mkdirs();
        return dir;
    }

    private boolean isSavedImage(File file) throws IOException {
        return DocProvider.mimeOf(file.getName()).startsWith("image/") && isInside(file, privatePicturesDir());
    }

    private JSONObject docJson(File f) throws Exception {
        JSONObject o = new JSONObject();
        o.put("path", f.getAbsolutePath());
        o.put("name", f.getName());
        o.put("size", f.length());
        o.put("mtime", f.lastModified());
        o.put("app", isInside(f, docAppDir()));
        return o;
    }

    private void scanDocs(File dir, int depth, JSONArray out, java.util.Set<String> seen, boolean appDir) {
        if (dir == null || depth > 8 || out.length() >= 4000) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File f : kids) {
            if (out.length() >= 4000) break;
            String n = f.getName();
            if (n.startsWith(".")) continue;
            if (f.isDirectory()) {
                if (!appDir && depth == 0 && n.equals("Android")) continue;
                scanDocs(f, depth + 1, out, seen, appDir);
            } else if (isDocName(n) && f.isFile() && f.length() > 0 && docAllowed(f)) {
                try {
                    if (seen.add(f.getCanonicalPath())) out.put(docJson(f));
                } catch (Exception ignored) {}
            }
        }
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists()) return f;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 10000; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return new File(dir, base + "_" + System.currentTimeMillis() + ext);
    }

    private static void copyFile(File from, File to) throws java.io.IOException {
        File tmp = File.createTempFile(".pdf-write-", ".part", to.getParentFile());
        try (InputStream is = new FileInputStream(from); FileOutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            os.getFD().sync();
        } catch (java.io.IOException e) {
            tmp.delete();
            throw e;
        }
        if (!tmp.renameTo(to)) { tmp.delete(); throw new java.io.IOException("cannot rename"); }
    }

    /** Pictures made by PDF Tools go to the gallery (Pictures/DWGFreeView). */
    private String saveDocImage(File tmp, String name, String ext) throws Exception {
        String mime = ext.equals("png") ? "image/png" : "image/jpeg";
        JSONObject o = new JSONObject();
        o.put("name", name);
        o.put("size", tmp.length());
        o.put("mtime", System.currentTimeMillis());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            android.content.ContentValues cv = new android.content.ContentValues();
            cv.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, name);
            cv.put(android.provider.MediaStore.Images.Media.MIME_TYPE, mime);
            cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/DWGFreeView");
            cv.put(android.provider.MediaStore.Images.Media.IS_PENDING, 1);
            Uri u = activity.getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
            if (u == null) throw new java.io.IOException("insert failed");
            try (InputStream is = new FileInputStream(tmp);
                 java.io.OutputStream os = activity.getContentResolver().openOutputStream(u)) {
                if (os == null) throw new java.io.IOException("no stream");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            } catch (Exception e) {
                activity.getContentResolver().delete(u, null, null);
                throw e;
            }
            cv.clear();
            cv.put(android.provider.MediaStore.Images.Media.IS_PENDING, 0);
            activity.getContentResolver().update(u, cv, null, null);
            o.put("path", u.toString());
        } else {
            File dest = uniqueFile(privatePicturesDir(), name);
            copyFile(tmp, dest);
            o.put("path", dest.getAbsolutePath());
        }
        return o.toString();
    }

    /** Sends an existing PDF file to the system print dialog unchanged. */
    private static class PdfFilePrintAdapter extends PrintDocumentAdapter {
        private final File file;
        PdfFilePrintAdapter(File f) { file = f; }
        @Override
        public void onLayout(PrintAttributes oldA, PrintAttributes newA, android.os.CancellationSignal signal,
                             LayoutResultCallback cb, Bundle extras) {
            if (signal.isCanceled()) { cb.onLayoutCancelled(); return; }
            cb.onLayoutFinished(new android.print.PrintDocumentInfo.Builder(file.getName())
                .setContentType(android.print.PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(android.print.PrintDocumentInfo.PAGE_COUNT_UNKNOWN).build(), true);
        }
        @Override
        public void onWrite(android.print.PageRange[] pages, ParcelFileDescriptor dest,
                            android.os.CancellationSignal signal, WriteResultCallback cb) {
            try (InputStream is = new FileInputStream(file);
                 FileOutputStream os = new FileOutputStream(dest.getFileDescriptor())) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = is.read(buf)) > 0) {
                    if (signal.isCanceled()) { cb.onWriteCancelled(); return; }
                    os.write(buf, 0, n);
                }
                cb.onWriteFinished(new android.print.PageRange[]{ android.print.PageRange.ALL_PAGES });
            } catch (Exception e) {
                cb.onWriteFailed(e.getMessage());
            }
        }
    }

    /** <input type=file> support: open the system picker and hand the chosen files to the page. */
    boolean showDocChooser(android.webkit.ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams params) {
        if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
        fileChooserCallback = cb;
        try {
            java.util.ArrayList<String> mimes = new java.util.ArrayList<>();
            String[] accept = params == null ? null : params.getAcceptTypes();
            if (accept != null) for (String raw : accept) {
                if (raw == null) continue;
                for (String a : raw.split(",")) {
                    a = a.trim().toLowerCase(java.util.Locale.US);
                    if (a.isEmpty()) continue;
                    String m = a.startsWith(".") ? DocProvider.mimeOf("x" + a) : a;
                    if (m.contains("/") && !mimes.contains(m)) mimes.add(m);
                }
            }
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            if (mimes.size() == 1) i.setType(mimes.get(0));
            else {
                i.setType("*/*");
                if (!mimes.isEmpty() && !mimes.contains("*/*") && !mimes.contains("application/octet-stream"))
                    i.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
            }
            if (params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            activity.startActivityForResult(Intent.createChooser(i, "Choose files"), REQ_FILE_CHOOSER);
            return true;
        } catch (Exception e) {
            fileChooserCallback = null;
            cb.onReceiveValue(null);
            return true;
        }
    }

    void finishFileChooser(int resultCode, Intent data) {
        android.webkit.ValueCallback<Uri[]> cb = fileChooserCallback;
        fileChooserCallback = null;
        if (cb == null) return;
        Uri[] res = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                int n = data.getClipData().getItemCount();
                res = new Uri[n];
                for (int i = 0; i < n; i++) res[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                res = new Uri[]{ data.getData() };
            }
        }
        cb.onReceiveValue(res);
    }

    private boolean hasRuntimePermission(String permission) {
        return activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    void requestCamera(PermissionRequest request) {
        String[] resources = request.getResources();
        if (!"file".equals(request.getOrigin().getScheme())
                || resources.length != 1 || !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0])) {
            request.deny();
        } else if (hasRuntimePermission(Manifest.permission.CAMERA)) {
            request.grant(resources);
        } else if (pendingCamera == null) {
            pendingCamera = request;
            activity.requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_PERM_CAMERA);
        } else {
            request.deny();
        }
    }

    void cancelCamera(PermissionRequest request) {
        if (pendingCamera == request) pendingCamera = null;
    }

    void finishCameraPermission() {
        PermissionRequest request = pendingCamera;
        pendingCamera = null;
        if (request == null) return;
        if (hasRuntimePermission(Manifest.permission.CAMERA)) {
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            request.deny();
        }
    }

    WebResourceResponse readDocument(Uri uri, Map<String, String> headers) throws IOException {
        String path = uri.getQueryParameter("p");
        if (path == null) return null;
        File file = new File(path);
        if (!docAllowed(file) || !file.isFile()) return null;
        return new WebResourceResponse(DocProvider.mimeOf(file.getName()), null, 200, "OK",
            headers, new FileInputStream(file));
    }

    void destroy() {
        finishFileChooser(Activity.RESULT_CANCELED, null);
        pendingCamera = null;
        pendingDocPermCb = null;
        clearPendingWrites();
    }

    private synchronized void clearPendingWrites() {
        closed = true;
        for (String token : new java.util.ArrayList<>(docWrites.keySet())) docWriteAbort(token);
    }
}
