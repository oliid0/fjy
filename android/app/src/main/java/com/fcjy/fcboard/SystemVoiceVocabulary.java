package com.fcjy.fcboard;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.view.KeyEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The Home Assistant sentence subset with a corresponding Android operation. */
final class SystemVoiceVocabulary {
    private static final class Rule {
        final String action;
        final Pattern pattern;
        final boolean hasPercent;

        Rule(JSONObject entry) throws Exception {
            action = entry.getString("action");
            String regex = entry.getString("pattern");
            pattern = Pattern.compile(regex, Pattern.CASE_INSENSITIVE);
            hasPercent = regex.contains("(?<percent>");
        }
    }

    private static List<Rule> rules;
    private static synchronized List<Rule> rules(Context context) throws Exception {
        if (rules == null) {
            JSONArray entries = SystemVoiceActions.readVocabulary(context, "voice-device-intents.json")
                .getJSONArray("intents");
            List<Rule> parsed = new ArrayList<>(entries.length());
            for (int i = 0; i < entries.length(); i++) {
                parsed.add(new Rule(entries.getJSONObject(i)));
            }
            rules = parsed;
        }
        return rules;
    }

    static SystemVoiceActions.Status execute(Context context, String transcript, boolean deviceOnly) throws Exception {
        for (Rule rule : rules(context)) {
            Matcher match = rule.pattern.matcher(transcript);
            if (!match.matches()) continue;
            if ("turn_on".equals(rule.action) || "turn_off".equals(rule.action)) {
                SystemVoiceActions.Status status = SystemVoiceSettings.toggle(context, match.group("target"),
                    "turn_on".equals(rule.action));
                if (status != SystemVoiceActions.Status.UNHANDLED) return status;
                continue;
            }
            if (rule.action.startsWith("media_")) {
                return media(context, rule.action);
            }
            if ("weather".equals(rule.action)) {
                if (deviceOnly) return SystemVoiceActions.Status.UNHANDLED;
                return SystemVoiceActions.start(context, new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://www.weather.com.cn/")), SystemVoiceActions.Status.OPENED);
            }
            int direction = 0;
            if ("volume_up".equals(rule.action)) direction = 1;
            if ("volume_down".equals(rule.action)) direction = -1;
            if ("adjust_volume".equals(rule.action)) {
                direction = match.group("direction").matches("(?i)up|increase") ? 1 : -1;
            }
            String percent = rule.hasPercent ? match.group("percent") : null;
            return volume(context, direction, percent);
        }
        return SystemVoiceActions.Status.UNHANDLED;
    }

    private static SystemVoiceActions.Status media(Context context, String action) {
        AudioManager audio = context.getSystemService(AudioManager.class);
        int key = switch (action) {
            case "media_pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE;
            case "media_play" -> KeyEvent.KEYCODE_MEDIA_PLAY;
            case "media_next" -> KeyEvent.KEYCODE_MEDIA_NEXT;
            case "media_previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS;
            default -> 0;
        };
        if (audio == null || key == 0) return SystemVoiceActions.Status.FAILED;
        audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, key));
        audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, key));
        return SystemVoiceActions.Status.DISPATCHED;
    }

    private static SystemVoiceActions.Status volume(Context context, int direction, String percent) {
        AudioManager audio = context.getSystemService(AudioManager.class);
        if (audio == null || audio.isVolumeFixed()) return SystemVoiceActions.Status.FAILED;
        int stream = AudioManager.STREAM_MUSIC;
        int amount = percent == null ? 0 : percentage(percent);
        if (amount < 0 || amount > 100) return SystemVoiceActions.Status.FAILED;
        int min = Build.VERSION.SDK_INT >= 28 ? audio.getStreamMinVolume(stream) : 0;
        int max = audio.getStreamMaxVolume(stream);
        int step = Math.round((max - min) * amount / 100.0f);
        if (direction != 0 && (amount > 0 || percent == null)) step = Math.max(step, 1);
        int before = audio.getStreamVolume(stream);
        int target = direction == 0 ? min + step : Math.max(min, Math.min(max, before + direction * step));
        if (target == before) return SystemVoiceActions.Status.COMPLETED;
        try {
            audio.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI);
            if (waitForVolume(audio, stream, target)) return SystemVoiceActions.Status.COMPLETED;
        } catch (SecurityException restricted) {
            if (direction == 0 || percent != null) return SystemVoiceActions.Status.FAILED;
        }
        if (direction == 0 || percent != null) return SystemVoiceActions.Status.FAILED;
        audio.adjustStreamVolume(stream, direction > 0 ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER,
            AudioManager.FLAG_SHOW_UI);
        return waitForVolume(audio, stream, target)
            ? SystemVoiceActions.Status.COMPLETED : SystemVoiceActions.Status.FAILED;
    }

    private static boolean waitForVolume(AudioManager audio, int stream, int target) {
        for (int sample = 0; sample < 4; sample++) {
            if (audio.getStreamVolume(stream) == target) return true;
            if (sample < 3) android.os.SystemClock.sleep(40);
        }
        return false;
    }

    static int percentage(String value) {
        if (value.matches("[0-9]{1,3}")) return Integer.parseInt(value);
        String digits = "零一二三四五六七八九";
        value = value.replace('两', '二').replace('兩', '二').replace('〇', '零');
        if (value.matches("[一]百")) return 100;
        if (value.matches("[一二三四五六七八九]?十[一二三四五六七八九]?")) {
            int tens = value.charAt(0) == '十' ? 1 : digits.indexOf(value.charAt(0));
            char last = value.charAt(value.length() - 1);
            return tens * 10 + (last == '十' ? 0 : digits.indexOf(last));
        }
        if (value.length() == 1) return digits.indexOf(value.charAt(0));
        if (value.length() == 2 && value.chars().allMatch(letter -> digits.indexOf(letter) >= 0))
            return digits.indexOf(value.charAt(0)) * 10 + digits.indexOf(value.charAt(1));
        return -1;
    }
}
