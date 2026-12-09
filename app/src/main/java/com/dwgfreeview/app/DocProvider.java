package com.dwgfreeview.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Read-only provider that lets other apps (share sheet, "open with") read a document
 * the user explicitly chose to share from PDF Tools. Only files registered through
 * {@link #share} are reachable, each under an unguessable token.
 */
public class DocProvider extends ContentProvider {

    private static final ConcurrentHashMap<String, File> SHARED = new ConcurrentHashMap<>();

    static Uri share(Context ctx, File f) {
        String token = Long.toHexString(System.nanoTime())
            + Integer.toHexString(new java.security.SecureRandom().nextInt());
        SHARED.put(token, f);
        return new Uri.Builder().scheme("content")
            .authority(ctx.getPackageName() + ".docs")
            .appendPath(token).appendPath(f.getName()).build();
    }

    static String mimeOf(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.US);
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (n.endsWith(".doc")) return "application/msword";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private static File fileFor(Uri uri) {
        java.util.List<String> seg = uri.getPathSegments();
        return seg.isEmpty() ? null : SHARED.get(seg.get(0));
    }

    @Override public boolean onCreate() { return true; }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        File f = fileFor(uri);
        String[] cols = projection != null ? projection
            : new String[]{ OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        MatrixCursor c = new MatrixCursor(cols, 1);
        if (f == null) return c;
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = f.getName();
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = f.length();
            else row[i] = null;
        }
        c.addRow(row);
        return c;
    }

    @Override
    public String getType(Uri uri) {
        File f = fileFor(uri);
        return f == null ? null : mimeOf(f.getName());
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = fileFor(uri);
        if (f == null || !f.isFile()) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { return 0; }
}
