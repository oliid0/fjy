package com.fcjy.fcboard;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.AlarmClock;
import org.json.JSONObject;
import java.util.Locale;

/** Only a fixed set of Android actions. Never deserialize an arbitrary Intent. */
final class VoiceIntent {
    private static int integer(JSONObject args, String name, int min, int max) {
        double value = args.optDouble(name, Double.NaN);
        if (!Double.isFinite(value) || value != Math.rint(value) || value < min || value > max)
            throw new IllegalArgumentException("Invalid " + name);
        return (int)value;
    }

    static SystemVoiceActions.Status open(Context context, JSONObject args) {
        String kind = args.optString("kind");
        String to = args.optString("recipient").trim();
        String message = args.optString("message");
        String title = args.optString("title");
        if (message.length() > 8000 || to.length() > 256 || title.length() > 256 ||
                to.contains("\n") || to.contains("\r")) throw new IllegalArgumentException("Invalid draft");
        Intent intent;
        switch (kind) {
            case "alarm":
            case "timer":
                boolean alarm = kind.equals("alarm");
                intent = new Intent(alarm ? AlarmClock.ACTION_SET_ALARM : AlarmClock.ACTION_SET_TIMER)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, true);
                if (!title.isEmpty()) intent.putExtra(AlarmClock.EXTRA_MESSAGE, title);
                if (alarm) {
                    intent.putExtra(AlarmClock.EXTRA_HOUR, integer(args, "hour", 0, 23));
                    intent.putExtra(AlarmClock.EXTRA_MINUTES, integer(args, "minute", 0, 59));
                } else intent.putExtra(AlarmClock.EXTRA_LENGTH, integer(args, "seconds", 1, 86400));
                return SystemVoiceActions.start(context, intent, SystemVoiceActions.Status.DISPATCHED);
            case "sms":
                if (!to.matches("[+]?([0-9][ -]?){3,20}")) throw new IllegalArgumentException("Phone number required");
                intent = new Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", to, null))
                    .putExtra("sms_body", message);
                break;
            case "email":
                intent = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + Uri.encode(to, "@")
                    + "?subject=" + Uri.encode(title) + "&body=" + Uri.encode(message)))
                    .putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, message);
                break;
            case "note":
                intent = new Intent("com.google.android.gms.actions.CREATE_NOTE").setType("text/plain")
                    .putExtra("android.intent.extra.NAME", title).putExtra(Intent.EXTRA_TEXT, message);
                break;
            case "wechat":
            case "whatsapp":
                boolean whatsapp = kind.equals("whatsapp");
                if (whatsapp && to.matches("[+]?[0-9]{7,15}")) {
                    intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + to.replace("+", "")
                        + "?text=" + Uri.encode(message)));
                } else {
                    intent = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message);
                }
                intent.setPackage(whatsapp ? "com.whatsapp" : "com.tencent.mm");
                break;
            case "link":
                Uri uri = Uri.parse(args.optString("url"));
                String scheme = uri.getScheme();
                if (scheme == null || !scheme.toLowerCase(Locale.ROOT).matches("https?|weixin|whatsapp|geo|market|maps|tg|zoommtg|dingtalk") ||
                        uri.getUserInfo() != null || (scheme.startsWith("http") && uri.getHost() == null))
                    throw new IllegalArgumentException("Unsupported app link");
                intent = new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE);
                break;
            default: throw new IllegalArgumentException("Unsupported action");
        }
        return SystemVoiceActions.start(context, intent, SystemVoiceActions.Status.OPENED);
    }
}
