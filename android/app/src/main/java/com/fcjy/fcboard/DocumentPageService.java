package com.fcjy.fcboard;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.webkit.WebResourceResponse;
import java.io.*;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class DocumentPageService extends Service {
    private final ExecutorService transfers = Executors.newCachedThreadPool();
    private final IDocumentPage.Stub endpoint = new IDocumentPage.Stub() {
        public ParcelFileDescriptor open(String[] parts, Bundle metadata) {
            WebResourceResponse response = CoursewareSource.pageResponse(DocumentPageService.this, parts);
            metadata.putString("mime", response.getMimeType());
            metadata.putString("encoding", response.getEncoding());
            metadata.putString("reason", response.getReasonPhrase());
            metadata.putInt("status", response.getStatusCode());
            Bundle headers = new Bundle();
            for (Map.Entry<String,String> entry : response.getResponseHeaders().entrySet())
                headers.putString(entry.getKey(), entry.getValue());
            metadata.putBundle("headers", headers);
            InputStream body = response.getData();
            try {
                ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createReliablePipe();
                transfers.execute(() -> {
                    try (InputStream in = body; OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])) {
                        byte[] buffer = new byte[32768];
                        int n;
                        try { while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n); }
                        catch (IOException error) { pipe[1].closeWithError("Document page transfer stopped"); }
                    } catch (IOException ignored) { }
                });
                return pipe[0];
            } catch (IOException error) {
                try { body.close(); } catch (IOException ignored) { }
                throw new IllegalStateException(error.toString());
            }
        }
    };
    @Override public IBinder onBind(Intent intent) { return endpoint; }
    @Override public void onDestroy() { transfers.shutdown(); super.onDestroy(); }

    /** Called by WebView's resource interception thread. Keep the service bound until Chromium closes the body. */
    static WebResourceResponse request(Context context, String[] parts) {
        WorkerBinding binding = new WorkerBinding(context, DocumentPageService.class);
        try {
            Bundle metadata = new Bundle();
            ParcelFileDescriptor fd = IDocumentPage.Stub.asInterface(binding.await()).open(parts, metadata);
            Map<String, String> headers = new HashMap<>();
            Bundle items = metadata.getBundle("headers");
            for (String name : items.keySet()) headers.put(name, items.getString(name));
            InputStream stream = new FilterInputStream(new ParcelFileDescriptor.AutoCloseInputStream(fd)) {
                @Override public void close() throws IOException {
                    try { super.close(); } finally { binding.close(); }
                }
            };
            return new WebResourceResponse(metadata.getString("mime"), metadata.getString("encoding"),
                metadata.getInt("status"), metadata.getString("reason"), headers, stream);
        } catch (Exception failure) {
            binding.close();
            return new WebResourceResponse("text/plain", "UTF-8", 503, "Document process unavailable",
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
    }
}
