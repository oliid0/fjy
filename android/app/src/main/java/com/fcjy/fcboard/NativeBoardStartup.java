package com.fcjy.fcboard;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import java.io.File;
import org.json.JSONException;
import org.json.JSONObject;

/** A normal Android launch starts a fresh scratch page. An intentional saved
 * exit still restores through the existing workspace, including imported files. */
final class NativeBoardStartup {
    static final String CONTACT_TOKEN = "native-opening-page";
    private final SharedPreferences preferences;
    private final boolean newProfile;

    NativeBoardStartup(Context context) {
        preferences = context.getSharedPreferences("native-board-startup", Context.MODE_PRIVATE);
        newProfile = !new File(context.getDataDir(), "app_webview").exists();
    }

    JSONObject openingProfile() {
        if (preferences.getBoolean("restore", false)) return null;
        String record = preferences.getString("pen", null);
        if (record == null) return newProfile ? new JSONObject() : null;
        try {
            JSONObject profile = new JSONObject(record);
            return profile.optBoolean("supported") ? profile : null;
        } catch (JSONException invalid) {
            return null;
        }
    }

    void saveProfile(JSONObject value) {
        String next = value.toString();
        if (!next.equals(preferences.getString("pen", null))) {
            preferences.edit().putString("pen", next).apply();
        }
    }

    void saveExit(boolean preserve) throws java.io.IOException {
        if (!preferences.edit().putBoolean("restore", preserve).commit()) {
            throw new java.io.IOException("Unable to save the next whiteboard launch mode");
        }
    }

    void completeRestore() {
        if (preferences.getBoolean("restore", false)) preferences.edit().remove("restore").apply();
    }

    static int background(JSONObject profile) {
        return Color.parseColor(profile.optString("background", "#ffffff"));
    }
}
