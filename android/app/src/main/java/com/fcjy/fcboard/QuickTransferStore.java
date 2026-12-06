package com.fcjy.fcboard;

import android.content.Context;
import android.net.Uri;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.json.JSONObject;

final class QuickTransferStore {
    static final long MAX_BYTES = 512L * 1024 * 1024;
    static final int MAX_FILES = 50;
    private final File history;

    QuickTransferStore(Context context) throws IOException {
        history = directory(new File(context.getFilesDir(), "quick-transfer"));
        File[] previous = history.listFiles((root, name) -> name.endsWith(".part"));
        if (previous != null) for (File path : previous) remove(path);
    }

    static File directory(File file) throws IOException {
        if (!file.isDirectory() && !file.mkdirs()) throw new IOException("Cannot create file storage");
        return file;
    }

    static String name(String value) {
        String name = value.replaceAll("[/\\\\\\p{Cntrl}]", "_").trim();
        if (name.isEmpty() || ".".equals(name) || "..".equals(name)) return "File";
        while (name.getBytes(StandardCharsets.UTF_8).length > 240) {
            int end = name.offsetByCodePoints(name.length(), -1);
            name = name.substring(0, end);
        }
        return name;
    }

    static String type(String value) {
        return value.matches("[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+") && value.length() < 160
            ? value : "application/octet-stream";
    }

    static boolean validId(String id) {
        return id != null && id.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}");
    }

    static void remove(File path) throws IOException {
        File[] children = path.listFiles();
        if (children != null) for (File child : children) remove(child);
        if (path.exists() && !path.delete()) throw new IOException("Cannot remove transfer file");
    }

    static final class Item {
        final String id, name, type;
        final File content;
        final long size, modified;

        Item(String id, String name, String type, File content, long size, long modified) {
            this.id = id;
            this.name = name;
            this.type = type;
            this.content = content;
            this.size = size;
            this.modified = modified;
        }

        JSObject info() {
            return new JSObject().put("id", id).put("name", name).put("type", type)
                .put("size", size).put("modified", modified).put("uri", Uri.fromFile(content).toString());
        }
    }

    final class Pending {
        final String id = UUID.randomUUID().toString();
        final String name, type;
        final long size;
        private final File path;
        private final FileOutputStream output;
        private long offset;
        private boolean finished;

        Pending(String name, String type, long size) throws IOException {
            if (size < 0 || size > MAX_BYTES || size > history.getUsableSpace()) {
                throw new IOException("The file exceeds the transfer or available storage limit");
            }
            this.name = name(name);
            this.type = type(type);
            this.size = size;
            path = directory(new File(history, id + ".part"));
            output = new FileOutputStream(new File(path, "content"));
        }

        synchronized void append(byte[] bytes, int count) throws IOException {
            if (finished || count <= 0 || count > bytes.length || offset + count > size) {
                throw new IOException("Unexpected file length");
            }
            output.write(bytes, 0, count);
            offset += count;
        }

        synchronized Item finish() throws Exception {
            if (finished || offset != size) throw new IOException("Incomplete transfer");
            output.close();
            File target = new File(history, id);
            Item item = new Item(id, name, type, new File(target, "content"), size, System.currentTimeMillis());
            try (FileOutputStream output = new FileOutputStream(new File(path, "metadata"))) {
                output.write(item.info().toString().getBytes(StandardCharsets.UTF_8));
            }
            if (!path.renameTo(target)) throw new IOException("Cannot commit transfer");
            finished = true;
            return item;
        }

        synchronized void abort() {
            if (!finished) {
                finished = true;
                try { output.close(); } catch (IOException ignored) { }
                try { remove(path); } catch (IOException ignored) { }
            }
        }
    }

    Item item(String id) throws Exception {
        if (!validId(id)) throw new IOException("Invalid transfer identifier");
        File folder = new File(history, id);
        File content = new File(folder, "content");
        File metadata = new File(folder, "metadata");
        if (!content.isFile() || !metadata.isFile() || metadata.length() > 8192) {
            throw new IOException("Transfer file is missing");
        }
        byte[] data = new byte[(int) metadata.length()];
        try (java.io.DataInputStream stream = new java.io.DataInputStream(new FileInputStream(metadata))) {
            stream.readFully(data);
        }
        JSONObject info = new JSONObject(new String(data, StandardCharsets.UTF_8));
        return new Item(id, info.getString("name"), info.getString("type"), content,
            content.length(), info.getLong("modified"));
    }

    List<Item> items() {
        List<Item> items = new ArrayList<>();
        String[] ids = history.list();
        if (ids != null) for (String id : ids) {
            if (!validId(id)) continue;
            try { items.add(item(id)); } catch (Exception ignored) { }
        }
        items.sort(Comparator.comparingLong((Item item) -> item.modified).reversed());
        return items;
    }

    void delete(String id) throws IOException {
        if (!validId(id)) throw new IOException("Invalid transfer identifier");
        remove(new File(history, id));
    }
}
