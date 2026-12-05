package com.fcjy.fcboard;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Locale;
import org.json.JSONObject;

/** Exact lookup in the checksum-pinned MIT ECDICT projection; no model weights.
 * Only sourced known terms return here when a translation is still pending. */
final class NativeLexicon {
    private final JSONObject entries;
    NativeLexicon(Context context) throws Exception {
        InputStream source;
        try { source = context.getAssets().open("dictionary/en-zh.json"); }
        catch (java.io.FileNotFoundException missing) {
            // The dictionary is an optional fallback. A missing asset must
            // behave like a lookup miss so the service still runs native OPUS.
            entries = new JSONObject();
            return;
        }
        try (InputStream input = source; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16384]; int count;
            while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
            JSONObject data = new JSONObject(bytes.toString("UTF-8"));
            if (data.getInt("version") != 1) throw new IllegalStateException("Unsupported local dictionary");
            entries = data.getJSONObject("entries");
        }
    }
    static boolean canLookUp(String text) {
        return text.trim().toLowerCase(Locale.ROOT).matches("[a-z][a-z'\\-]{0,39}");
    }
    String lookup(String text) {
        if (!canLookUp(text)) return null;
        String key = text.trim().toLowerCase(Locale.ROOT);
        String value = entries.optString(key, "");
        return value.isEmpty() ? null : value;
    }
}
