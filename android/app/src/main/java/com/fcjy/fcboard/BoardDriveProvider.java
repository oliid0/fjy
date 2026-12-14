package com.fcjy.fcboard;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.*;
import android.os.storage.StorageManager;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.OsConstants;
import com.getcapacitor.JSObject;
import java.io.*;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import okhttp3.Response;

/** Private :media_engine endpoint. Only metadata crosses Binder. ExoPlayer
 * opens a seekable content URI without receiving the account's access token. */
public final class BoardDriveProvider extends ContentProvider {
    private final ConcurrentHashMap<String, BoardCloudDrive.Operation> active = new ConcurrentHashMap<>();
    private static final class Holder { static final BoardCloudDrive drive = new BoardCloudDrive(); }
    static Uri root(Context context) {
        return Uri.parse("content://" + context.getPackageName() + ".drive");
    }
    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String action, String id, Bundle args) {
        Bundle result = new Bundle();
        if ("cancel".equals(action)) {
            BoardCloudDrive.Operation running = active.get(id);
            if (running != null) running.cancel();
            return result;
        }
        BoardCloudDrive.Operation op = new BoardCloudDrive.Operation();
        if (active.putIfAbsent(id, op) != null) throw new IllegalArgumentException("Duplicate request");
        try {
            JSObject data = execute(action, args, op);
            SpeechMessage.put(getContext(), result, data);
        } catch (Exception error) {
            String message = error.getMessage();
            result.putString("failure", message != null && message.matches("DRIVE_[A-Z_]+( -?[0-9]+)?")
                ? message : "DRIVE_REQUEST_FAILED");
        } finally { active.remove(id); }
        return result;
    }

    private JSObject execute(String action, Bundle args, BoardCloudDrive.Operation op) throws Exception {
        Context context = getContext();
        BoardCloudDrive drive = Holder.drive;
        if ("status".equals(action)) return drive.status();
        BoardCloudDrive.Provider provider = BoardCloudDrive.Provider.valueOf(args.getString("provider", ""));
        String folder = args.getString("folder", "");
        String name = args.getString("name", "");
        String fileId = args.getString("fileId", "");
        switch (action) {
            case "login": return drive.start(provider, op);
            case "poll": return drive.poll(provider, op);
            case "logout": drive.disconnect(provider); break;
            case "verify": return new JSObject().put("url", drive.verificationUrl(provider));
            case "list": return drive.list(provider, folder, args.getString("cursor", ""), op);
            case "upload":
                drive.upload(provider, folder, name, new File(args.getString("staged")), op);
                break;
            case "saveCopy":
            case "pickUpload":
                Uri uri = Uri.parse(args.getString("picked"));
                if (!"content".equals(uri.getScheme()) || root(context).getAuthority().equals(uri.getAuthority()))
                    throw new IOException("DRIVE_INVALID_FILE");
                if ("saveCopy".equals(action)) {
                    try (Response response = drive.open(provider, fileId, -1, op);
                         OutputStream output = context.getContentResolver().openOutputStream(uri, "w")) {
                        if (response.body() == null || output == null) throw new IOException("DRIVE_INVALID_FILE");
                        long bytes = BoardCloudDrive.copy(response.body().byteStream(), output, op, Long.MAX_VALUE);
                        long expected = response.body().contentLength();
                        if (expected >= 0 && expected != bytes) throw new IOException("DRIVE_INVALID_FILE");
                    }
                    break;
                }
                try (Cursor cursor = context.getContentResolver().query(uri,
                        new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                    if (cursor == null || !cursor.moveToFirst()) throw new IOException("DRIVE_INVALID_FILE");
                    name = cursor.getString(0);
                }
                File temp = File.createTempFile("drive-upload-", ".tmp", context.getCacheDir());
                try {
                    try (InputStream input = context.getContentResolver().openInputStream(uri)) {
                        if (input == null) throw new IOException("DRIVE_INVALID_FILE");
                        BoardCloudDrive.copy(input, temp, op, Long.MAX_VALUE);
                    }
                    drive.upload(provider, folder, name, temp, op);
                } finally { temp.delete(); }
                break;
            case "document":
                try (Response response = drive.open(provider, fileId, -1, op)) {
                    if (response.body() == null) throw new IOException("DRIVE_INVALID_FILE");
                    return CoursewareSource.store(context, () -> response.body().byteStream(), op)
                        .put("name", name).put("mime", "application/octet-stream");
                }
            case "download":
                File copy = new File(args.getString("staged"));
                return new JSObject().put("size", drive.download(provider, fileId, copy, op, FactoryPageExport.MAX_BYTES));
            default: throw new IOException("DRIVE_INVALID_FILE");
        }
        return new JSObject();
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        List<String> path = uri.getPathSegments();
        if (!"r".equals(mode) || path.size() != 2) throw new FileNotFoundException();
        RemoteFile stream = new RemoteFile(BoardCloudDrive.Provider.valueOf(path.get(0)), path.get(1));
        try {
            stream.seek(0);
            stream.thread.start();
            return getContext().getSystemService(StorageManager.class).openProxyFileDescriptor(
                ParcelFileDescriptor.MODE_READ_ONLY, stream, new Handler(stream.thread.getLooper()));
        } catch (Exception unavailable) {
            stream.onRelease();
            throw new FileNotFoundException("Cloud media unavailable");
        }
    }

    private static final class RemoteFile extends ProxyFileDescriptorCallback {
        final HandlerThread thread = new HandlerThread("drive-stream");
        final BoardCloudDrive.Provider provider;
        final String file;
        final BoardCloudDrive.Operation op = new BoardCloudDrive.Operation();
        long length, position;
        Response response;
        InputStream input;
        RemoteFile(BoardCloudDrive.Provider provider, String file) { this.provider = provider; this.file = file; }
        void seek(long offset) throws Exception {
            if (response != null) response.close();
            response = Holder.drive.open(provider, file, offset, op);
            if (response.body() == null) throw new EOFException();
            String range = response.header("Content-Range", "");
            if (response.code() == 206 && range.startsWith("bytes " + offset + "-")) {
                length = Long.parseLong(range.substring(range.lastIndexOf('/') + 1));
            } else if (offset == 0 && response.code() == 200) {
                length = response.body().contentLength();
            } else throw new IOException("Invalid media range");
            if (length <= offset) throw new EOFException();
            input = response.body().byteStream();
            position = offset;
        }
        @Override public long onGetSize() { return length; }
        @Override public int onRead(long offset, int size, byte[] data) throws ErrnoException {
            if (offset >= length) return 0;
            try {
                if (position != offset) seek(offset);
                int total = 0;
                while (total < size && position < length) {
                    int count = input.read(data, total, size - total);
                    if (count <= 0) throw new EOFException();
                    position += count;
                    total += count;
                }
                return total;
            } catch (Exception unavailable) { throw new ErrnoException("read", OsConstants.EIO); }
        }
        @Override public void onRelease() {
            op.cancel();
            if (response != null) response.close();
            if (thread.isAlive()) thread.quitSafely();
        }
    }

    @Override public String getType(Uri uri) { return null; }
    @Override public Cursor query(Uri uri, String[] projection, String filter, String[] args, String sort) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
