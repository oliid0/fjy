package com.fcjy.fcboard;

import android.app.Service;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Messenger;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.airplay.util.NetworkUtils;
import com.airplay.util.PeerWebRuntime;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** LAN, Bluetooth, and file I/O for the quick transfer panel in :media_engine. */
public final class QuickTransferService extends Service {
    private interface Work { void run() throws Exception; }
    private final Handler main = new Handler(Looper.getMainLooper());
    private Qr qr;
    private boolean destroyed;
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final Map<String, QuickTransferStore.Pending> writes = new HashMap<>();
    private final Map<String, QuickTransferStore.Item> outgoing = new HashMap<>();
    private QuickTransferStore store;
    private LocalSendTransfer nearby;
    private AndroidMtaTransfer mta;
    private AndroidQuickShare quickShare;
    private AndroidHuaweiShare huaweiShare;
    private long retryBluetoothAt;
    private long retryQuickShareAt;
    private long retryHuaweiShareAt;
    private String nearbyAddress;

    private final Messenger endpoint = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        Bundle data = message.getData();
        try {
            Call call = new Call(SpeechMessage.read(data), message.replyTo, data.getString("id", ""));
            switch (data.getString("method", "")) {
                case "start": start(call); break;
                case "stop": stop(call); break;
                case "peers": peers(call); break;
                case "answer": answer(call); break;
                case "send": send(call); break;
                case "qrStart": qrStart(call); break;
                case "qrClose": qrClose(call); break;
                case "history": history(call); break;
                case "delete": delete(call); break;
                case "document": document(call); break;
                case "playback": playback(call); break;
                case "pick": pick(call); break;
                case "share": share(call); break;
                case "saveInfo": saveInfo(call); break;
                case "save": save(call); break;
                default: call.reject("Unknown transfer operation", null);
            }
        } catch (Exception error) {
            reply(message.replyTo, data.getString("id", ""), new JSObject(), error.getMessage());
        }
        return true;
    }));

    @Override public IBinder onBind(Intent intent) { return endpoint.getBinder(); }

    private final class Call {
        private final JSObject data;
        final Messenger reply;
        final String id;
        Call(JSObject data, Messenger reply, String id) {
            this.data = data;
            this.reply = reply;
            this.id = id;
        }
        JSObject getData() { return data; }
        String getString(String key) { return data.optString(key); }
        String getString(String key, String fallback) { return data.optString(key, fallback); }
        boolean getBoolean(String key) { return data.optBoolean(key); }
        int getInt(String key, int fallback) { return data.optInt(key, fallback); }
        JSArray getArray(String key) throws Exception {
            org.json.JSONArray value = data.optJSONArray(key);
            return value == null ? null : new JSArray(value.toString());
        }
        void resolve() { resolve(new JSObject()); }
        void resolve(JSObject result) { QuickTransferService.this.reply(reply, id, result, null); }
        void reject(String message, Exception error) {
            QuickTransferService.this.reply(reply, id, new JSObject(), message == null ? "Transfer failed" : message);
        }
    }

    private void reply(Messenger listener, String id, JSObject value, String error) {
        if (listener == null) return;
        Bundle data = new Bundle();
        data.putString("id", id);
        if (error != null) data.putString("error", error);
        try {
            SpeechMessage.put(this, data, value);
            SpeechMessage.send(listener, null, data);
        } catch (Exception unavailable) {
            android.util.Log.w("FcboardTransfer", "Transfer listener unavailable", unavailable);
        }
    }

    private void work(Call call, Work task) {
        disk.execute(() -> {
            try { task.run(); }
            catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    private QuickTransferStore store() throws IOException {
        if (store == null) store = new QuickTransferStore(this);
        return store;
    }

    private void start(Call call) {
        work(call, () -> {
            List<NetworkUtils.LanLink> links = NetworkUtils.lanLinks(this);
            if (links.isEmpty()) {
                stopNearby();
                throw new IOException("Connect to Wi-Fi or Ethernet");
            }
            NetworkUtils.LanLink link = links.get(0);
            String address = link.getAddress().getHostAddress();
            String route = address + "/" + link.getPrefixLength();
            if (!route.equals(nearbyAddress)) stopNearby();
            boolean receiving = Boolean.TRUE.equals(call.getBoolean("receiving"));
            boolean discovering = Boolean.TRUE.equals(call.getBoolean("discovering"));
            nearbyAddress = route;
            Exception failure = null;
            try {
                if (nearby == null) {
                    LocalSendTransfer next = new LocalSendTransfer(this, address, store(),
                        event -> reply(call.reply, "", event, null));
                    next.receive(receiving);
                    try { next.open(); }
                    catch (Exception error) { next.stop(); throw error; }
                    nearby = next;
                } else {
                    nearby.receive(receiving);
                }
            } catch (Exception error) { failure = error; }
            try {
                if (call.getBoolean("bluetooth") &&
                        android.os.SystemClock.elapsedRealtime() >= retryBluetoothAt) {
                    if (mta == null) {
                        mta = new AndroidMtaTransfer(this, address, store(), event -> reply(call.reply, "", event, null));
                    }
                    mta.configure(receiving, discovering);
                } else if (mta != null) {
                    mta.stop();
                    mta = null;
                }
            } catch (Exception error) {
                if (mta != null) mta.stop();
                mta = null;
                retryBluetoothAt = android.os.SystemClock.elapsedRealtime() + 10000;
                if (failure == null) failure = error;
            }
            try {
                if (android.os.SystemClock.elapsedRealtime() >= retryQuickShareAt) {
                    if (quickShare == null) quickShare = new AndroidQuickShare(this, address, store(),
                        event -> reply(call.reply, "", event, null));
                    quickShare.configure(receiving, discovering, call.getBoolean("bluetooth"));
                }
            } catch (Exception | LinkageError error) {
                stopQuickShare();
                retryQuickShareAt = android.os.SystemClock.elapsedRealtime() + 10000;
                android.util.Log.w("FcboardTransfer", "Quick Share unavailable", error);
                if (failure == null) failure = new IOException("Quick Share unavailable", error);
            }
            try {
                if (android.os.SystemClock.elapsedRealtime() >= retryHuaweiShareAt) {
                    if (huaweiShare == null) huaweiShare = new AndroidHuaweiShare(this, address, link.getPrefixLength(),
                        store(), event -> reply(call.reply, "", event, null));
                    huaweiShare.configure(receiving, discovering);
                }
            } catch (Exception | LinkageError error) {
                stopHuaweiShare();
                retryHuaweiShareAt = android.os.SystemClock.elapsedRealtime() + 10000;
                android.util.Log.w("FcboardTransfer", "Huawei Share unavailable", error);
                if (failure == null) failure = new IOException("Huawei Share unavailable", error);
            }
            if (nearby == null && mta == null && quickShare == null && huaweiShare == null && failure != null) throw failure;
            call.resolve();
        });
    }

    private void stop(Call call) {
        work(call, () -> {
            stopNearby();
            call.resolve();
        });
    }

    private void stopNearby() {
        if (nearby != null) nearby.stop();
        if (mta != null) mta.stop();
        stopQuickShare();
        stopHuaweiShare();
        mta = null;
        nearby = null;
        nearbyAddress = null;
    }

    private void stopQuickShare() {
        AndroidQuickShare current = quickShare;
        quickShare = null;
        if (current != null) {
            try { current.stop(); }
            catch (Exception error) { android.util.Log.w("FcboardTransfer", "Quick Share close failed", error); }
        }
    }

    private void stopHuaweiShare() {
        AndroidHuaweiShare current = huaweiShare;
        huaweiShare = null;
        if (current != null) {
            try { current.stop(); }
            catch (Exception error) { android.util.Log.w("FcboardTransfer", "Huawei Share close failed", error); }
        }
    }

    private void peers(Call call) {
        work(call, () -> {
            JSArray list = nearby == null ? new JSArray() : nearby.peers();
            if (mta != null) appendPeers(list, mta.peers());
            if (quickShare != null) appendPeers(list, quickShare.peers());
            if (huaweiShare != null) appendPeers(list, huaweiShare.peers());
            call.resolve(new JSObject().put("peers", list));
        });
    }

    private static void appendPeers(JSArray list, JSArray devices) throws Exception {
        for (int i = 0; i < devices.length(); i++) list.put(devices.get(i));
    }

    private void answer(Call call) {
        String token = call.getString("id", "");
        if (token.startsWith("qr:")) {
            if (qr != null && token.equals(qr.pendingOffer)) {
                qr.pendingOffer = "";
                qr.runtime.command("answer", call.getData());
                call.resolve();
            } else {
                call.reject("The sender disconnected", null);
            }
            return;
        }
        work(call, () -> {
            String id = call.getString("id", "");
            boolean accept = Boolean.TRUE.equals(call.getBoolean("accept"));
            boolean handled;
            if (id.startsWith(AndroidMtaTransfer.REQUEST)) handled = mta != null && mta.answer(id, accept);
            else if (id.startsWith(AndroidQuickShare.REQUEST)) handled = quickShare != null && quickShare.answer(id, accept);
            else if (id.startsWith(AndroidHuaweiShare.REQUEST)) handled = huaweiShare != null && huaweiShare.answer(id, accept);
            else handled = nearby != null && nearby.answer(id, accept);
            if (!handled) throw new IOException("The sender disconnected");
            call.resolve();
        });
    }

    private void send(Call call) {
        work(call, () -> {
            String peer = call.getString("peer", "");
            List<QuickTransferStore.Item> files = select(call, false);
            java.util.function.Consumer<Exception> finish = error -> {
                if (error == null) call.resolve();
                else call.reject(error.getMessage(), error);
            };
            if (peer.startsWith("mta:")) {
                if (mta == null) throw new IOException("Bluetooth transfer is disabled");
                mta.send(peer, files, finish);
            } else if (peer.startsWith(AndroidQuickShare.PEER)) {
                if (quickShare == null) throw new IOException("Quick Share is disabled");
                quickShare.send(peer, files, finish);
            } else if (peer.startsWith(AndroidHuaweiShare.PEER)) {
                if (huaweiShare == null) throw new IOException("Huawei Share is disabled");
                huaweiShare.send(peer, files, finish);
            } else {
                if (nearby == null) throw new IOException("LocalSend is disabled");
                nearby.send(peer, files, call.getString("pin", ""), finish);
            }
        });
    }

    private void qrStart(Call call) {
        work(call, () -> {
            String mode = call.getString("mode"), origin = call.getString("origin"), session = call.getString("session");
            java.net.URI url = new java.net.URI(origin);
            if (!QuickTransferStore.validId(session) || !("upload".equals(mode) || "download".equals(mode))
                    || !"https".equals(url.getScheme()) || url.getHost() == null || url.getUserInfo() != null) {
                throw new IOException("Invalid file transfer room");
            }
            JSArray files = new JSArray();
            if ("download".equals(mode)) {
                for (QuickTransferStore.Item file : select(call, false)) files.put(file.info());
            }
            JSObject options = new JSObject().put("mode", mode).put("origin", origin).put("files", files);
            main.post(() -> {
                if (destroyed) { call.reject("File transfer ended", null); return; }
                if (qr != null) qr.close();
                qr = new Qr(call, session, options);
                qr.open();
            });
        });
    }

    private void qrClose(Call call) {
        work(call, () -> main.post(() -> {
            if (qr != null && qr.session.equals(call.getString("session"))) qr.close();
            call.resolve();
        }));
    }

    private final class Qr {
        final Call opening;
        final String session;
        final JSObject options;
        final Runnable expired = () -> fail("Scan service unavailable");
        volatile boolean closed;
        boolean ready;
        PeerWebRuntime runtime;
        String pendingOffer = "";

        Qr(Call opening, String session, JSObject options) {
            this.opening = opening;
            this.session = session;
            this.options = options;
        }

        void open() {
            try {
                runtime = new PeerWebRuntime(QuickTransferService.this, this::request,
                    () -> fail("File transfer WebView stopped"));
                runtime.start();
                main.postDelayed(expired, 12000);
            } catch (Exception error) { fail(error.getMessage()); }
        }

        String request(String method, String payload) {
            try {
                if (closed) throw new IOException("Room closed");
                if ("init".equals(method)) return options.toString();
                JSObject value = new JSObject(payload);
                if ("event".equals(method)) {
                    main.post(() -> event(value));
                    return "{}";
                }
                return disk.submit(() -> {
                    if (closed) throw new IOException("Room closed");
                    return bytes(method, value);
                }).get(20, java.util.concurrent.TimeUnit.SECONDS).toString();
            } catch (Exception error) {
                return new JSObject().put("error", error.getMessage() == null ? "Transfer failed" : error.getMessage()).toString();
            }
        }

        void event(JSObject value) {
            if (closed) return;
            String kind = value.optString("kind");
            if ("ready".equals(kind)) {
                ready = true;
                main.removeCallbacks(expired);
                opening.resolve(new JSObject().put("url", value.optString("url")));
            } else if ("offline".equals(kind)) {
                fail("Scan service unavailable");
            } else if ("failure".equals(kind)) {
                reply(opening.reply, "", new JSObject().put("kind", "qrStatus").put("session", session).put("offline", false), null);
            } else {
                String id = value.optString("id");
                if ("offer".equals(kind)) pendingOffer = id;
                if (("cancelled".equals(kind) || "done".equals(kind)) && id.equals(pendingOffer)) pendingOffer = "";
                reply(opening.reply, "", value, null);
            }
        }

        void fail(String reason) {
            if (ready) {
                reply(opening.reply, "", new JSObject().put("kind", "qrStatus").put("session", session).put("offline", true), null);
            } else {
                opening.reject(reason, null);
                ready = true;
            }
            close();
        }

        void close() {
            if (closed) return;
            closed = true;
            if (qr == this) qr = null;
            main.removeCallbacks(expired);
            if (!ready) opening.reject("File transfer room closed", null);
            if (runtime != null) runtime.close(false);
            disk.execute(() -> {
                for (QuickTransferStore.Pending pending : writes.values()) pending.abort();
                writes.clear();
            });
        }
    }

    private JSObject bytes(String method, JSObject value) throws Exception {
        String id = value.optString("id");
        QuickTransferStore.Pending pending = writes.get(id);
        switch (method) {
            case "read": {
                QuickTransferStore.Item file = outgoing.get(id);
                long offset = value.optLong("offset", -1);
                int length = value.optInt("length", 0);
                if (file == null || offset < 0 || length < 1 || length > 32768 || offset > file.size - length) {
                    throw new IOException("Invalid transfer read");
                }
                byte[] content = new byte[length];
                try (RandomAccessFile input = new RandomAccessFile(file.content, "r")) {
                    input.seek(offset);
                    input.readFully(content);
                }
                return new JSObject().put("data", Base64.encodeToString(content, Base64.NO_WRAP));
            }
            case "begin": {
                if (!writes.isEmpty()) throw new IOException("A file is already being received");
                QuickTransferStore.Pending file = store().new Pending(value.optString("name"), value.optString("type"), value.optLong("size", -1));
                writes.put(file.id, file);
                return new JSObject().put("id", file.id);
            }
            case "append": {
                String data = value.optString("data");
                if (pending == null || data.length() > 45000) throw new IOException("Invalid transfer chunk");
                byte[] content = Base64.decode(data, Base64.DEFAULT);
                pending.append(content, content.length);
                return new JSObject();
            }
            case "finish":
                if (pending == null) throw new IOException("Transfer expired");
                writes.remove(id);
                try { return pending.finish().info(); }
                finally { pending.abort(); }
            case "abort":
                if (pending != null) {
                    writes.remove(id);
                    pending.abort();
                }
                return new JSObject();
            default: throw new IOException("Unknown transfer operation");
        }
    }

    private void history(Call call) {
        work(call, () -> {
            JSArray result = new JSArray();
            for (QuickTransferStore.Item item : store().items()) result.put(item.info());
            call.resolve(new JSObject().put("files", result));
        });
    }

    private void delete(Call call) {
        work(call, () -> {
            for (QuickTransferStore.Item item : select(call, true)) store().delete(item.id);
            call.resolve();
        });
    }

    private void document(Call call) {
        work(call, () -> {
            QuickTransferStore.Item file = store().item(call.getString("id", ""));
            call.resolve(CoursewareSource.importSource(this, Uri.fromFile(file.content))
                .put("name", file.name).put("mime", file.type));
        });
    }

    private void playback(Call call) {
        work(call, () -> {
            QuickTransferStore.Item file = store().item(call.getString("id", ""));
            String mime = QuickTransferStore.type(call.getString("mime", ""));
            if (!(mime.startsWith("audio/") || mime.startsWith("video/")) || file.size == 0) {
                throw new IOException("Unsupported media");
            }
            String key = UUID.randomUUID().toString();
            File folder = QuickTransferStore.directory(new File(this.getFilesDir(), "media-" + key));
            File content = new File(folder, "0.media");
            try {
                try {
                    android.system.Os.link(file.content.getAbsolutePath(), content.getAbsolutePath());
                } catch (android.system.ErrnoException error) {
                    try (InputStream input = new FileInputStream(file.content); OutputStream output = new FileOutputStream(content)) {
                        copy(input, output, file.size);
                    }
                }
                JSArray entries = new JSArray();
                entries.put(new JSObject().put("uri", Uri.fromFile(content).toString()).put("name", file.name).put("mime", mime));
                call.resolve(new JSObject().put("key", key).put("entries", entries));
            } catch (Exception error) {
                QuickTransferStore.remove(folder);
                throw error;
            }
        });
    }

    private void pick(Call call) {
        work(call, () -> {
            File folder = null;
            try {
                JSArray selected = call.getArray("sources");
                if (selected == null || selected.length() > QuickTransferStore.MAX_FILES) {
                    throw new IOException("Too many files");
                }
                List<Uri> sources = new ArrayList<>();
                for (int i = 0; i < selected.length(); i++) sources.add(Uri.parse(selected.getString(i)));
                if (sources.isEmpty()) throw new IOException("No files selected");
                File cache = QuickTransferStore.directory(new File(this.getCacheDir(), "quick-transfer"));
                File[] old = cache.listFiles();
                if (old != null) for (File child : old) {
                    if (System.currentTimeMillis() - child.lastModified() > 86400000L) {
                        try { QuickTransferStore.remove(child); } catch (IOException ignored) { }
                    }
                }
                folder = QuickTransferStore.directory(new File(cache, UUID.randomUUID().toString()));
                Map<String, QuickTransferStore.Item> next = new HashMap<>();
                JSArray files = new JSArray();
                long total = 0;
                for (Uri uri : sources) {
                    QuickTransferStore.Item item = copySelection(uri, folder, QuickTransferStore.MAX_BYTES - total);
                    total += item.size;
                    next.put(item.id, item);
                    files.put(item.info());
                }
                outgoing.clear();
                outgoing.putAll(next);
                folder = null;
                call.resolve(new JSObject().put("files", files));
            } finally {
                if (folder != null) QuickTransferStore.remove(folder);
            }
        });
    }

    private QuickTransferStore.Item copySelection(Uri source, File batch, long remaining) throws Exception {
        if (source == null || !"content".equals(source.getScheme())) throw new IOException("Invalid file selection");
        ContentResolver resolver = this.getContentResolver();
        String name = "File";
        try (Cursor cursor = resolver.query(source, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                if (!cursor.isNull(0)) name = QuickTransferStore.name(cursor.getString(0));
                if (!cursor.isNull(1) && cursor.getLong(1) > remaining) throw new IOException("File selection exceeds 512 MB");
            }
        }
        String type = resolver.getType(source);
        String id = UUID.randomUUID().toString();
        File target = new File(QuickTransferStore.directory(new File(batch, id)), name);
        try (InputStream in = resolver.openInputStream(source); OutputStream out = new FileOutputStream(target)) {
            if (in == null) throw new IOException("Cannot read file");
            copy(in, out, remaining);
        }
        return new QuickTransferStore.Item(id, name, QuickTransferStore.type(type == null ? "" : type),
            target, target.length(), System.currentTimeMillis());
    }

    private List<QuickTransferStore.Item> select(Call call, boolean history) throws Exception {
        JSArray ids = call.getArray("ids");
        if (ids == null || ids.length() == 0 || (!history && ids.length() > QuickTransferStore.MAX_FILES)) {
            throw new IOException("Invalid file selection");
        }
        List<QuickTransferStore.Item> files = new ArrayList<>();
        for (int i = 0; i < ids.length(); i++) {
            String id = ids.getString(i);
            QuickTransferStore.Item file = history ? store().item(id) : outgoing.get(id);
            if (file == null) throw new IOException("File no longer available");
            files.add(file);
        }
        return files;
    }


    private void share(Call call) {
        work(call, () -> {
            List<QuickTransferStore.Item> files = select(call, false);
            JSArray uris = new JSArray();
            String authority = getPackageName() + ".fileprovider";
            for (QuickTransferStore.Item file : files) {
                uris.put(FileProvider.getUriForFile(this, authority, file.content).toString());
            }
            call.resolve(new JSObject().put("uris", uris).put("name", files.get(0).name).put("type", files.get(0).type));
        });
    }

    private void saveInfo(Call call) {
        work(call, () -> {
            List<QuickTransferStore.Item> files = select(call, true);
            call.resolve(new JSObject().put("count", files.size()).put("name", files.get(0).name)
                .put("type", files.get(0).type));
        });
    }

    private void save(Call call) {
        work(call, () -> {
            List<Uri> targets = new ArrayList<>();
            ContentResolver resolver = getContentResolver();
            try {
                Uri destination = Uri.parse(call.getString("destination"));
                if (!"content".equals(destination.getScheme())) throw new IOException("Invalid save destination");
                List<QuickTransferStore.Item> files = select(call, true);
                Uri directory = files.size() > 1
                    ? DocumentsContract.buildDocumentUriUsingTree(destination, DocumentsContract.getTreeDocumentId(destination))
                    : null;
                for (QuickTransferStore.Item file : files) {
                    Uri target = directory == null ? destination
                        : DocumentsContract.createDocument(resolver, directory, file.type, file.name);
                    if (target == null) throw new IOException("Cannot create destination");
                    targets.add(target);
                    try (InputStream in = new FileInputStream(file.content); OutputStream out = resolver.openOutputStream(target, "wt")) {
                        if (out == null) throw new IOException("Cannot write destination");
                        copy(in, out, file.size);
                    }
                }
                call.resolve(new JSObject().put("saved", true));
            } catch (Exception error) {
                for (Uri target : targets) {
                    try { DocumentsContract.deleteDocument(resolver, target); } catch (Exception ignored) { }
                }
                throw error;
            }
        });
    }

    private static void copy(InputStream input, OutputStream output, long maximum) throws IOException {
        byte[] buffer = new byte[65536];
        long written = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            written += count;
            if (written > maximum) throw new IOException("File exceeds its limit");
            output.write(buffer, 0, count);
        }
    }

    @Override public void onDestroy() {
        destroyed = true;
        if (qr != null) qr.close();
        disk.execute(() -> {
            stopNearby();
            for (QuickTransferStore.Pending pending : writes.values()) pending.abort();
            writes.clear();
        });
        disk.shutdown();
        super.onDestroy();
    }
}
