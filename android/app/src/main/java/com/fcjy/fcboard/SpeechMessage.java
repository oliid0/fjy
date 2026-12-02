package com.fcjy.fcboard;

import android.content.Context;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.DataInputStream;
import java.nio.charset.StandardCharsets;

final class SpeechMessage {
    static void put(Context context, Bundle data, JSObject value) throws Exception {
        byte[] bytes = value.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length <= 65536) { data.putByteArray("json", bytes); return; }
        File file = File.createTempFile("voice-ipc-", ".tmp", context.getCacheDir());
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(bytes);
            data.putParcelable("file", ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY));
        } finally { file.delete(); }
    }
    static JSObject read(Bundle data) throws Exception {
        byte[] bytes = data.getByteArray("json");
        if (bytes == null) {
            ParcelFileDescriptor file = data.getParcelable("file");
            try (DataInputStream in = new DataInputStream(new ParcelFileDescriptor.AutoCloseInputStream(file))) {
                long length = file.getStatSize();
                if (length < 0 || length > 8 * 1024 * 1024) throw new java.io.IOException("Invalid voice message size");
                bytes = new byte[(int) length];
                in.readFully(bytes);
            }
        }
        return new JSObject(new String(bytes, StandardCharsets.UTF_8));
    }
    static void send(android.os.Messenger target, android.os.Messenger reply, Bundle data) throws Exception {
        android.os.Message message = android.os.Message.obtain();
        message.setData(data);
        message.replyTo = reply;
        ParcelFileDescriptor file = data.getParcelable("file");
        try { target.send(message); }
        finally { if (file != null) file.close(); }
    }
}
