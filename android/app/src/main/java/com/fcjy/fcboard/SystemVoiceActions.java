package com.fcjy.fcboard;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.provider.CalendarContract;
import android.provider.Settings;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class SystemVoiceActions {
    private static final Pattern SEARCH = Pattern.compile(
        "^(?:用)?(?:(百度|必应|必應|bing|谷歌|google)\\s*)?搜索\\s*[“\"「]?(.+?)[”\"」]?$",
        Pattern.CASE_INSENSITIVE);

    private static final Pattern ENGLISH_SEARCH = Pattern.compile(
        "^(?:(baidu|bing|google)\\s+)?search\\s+(?:for\\s+)?[“\"「]?(.+?)[”\"」]?$",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern OPEN_APP = Pattern.compile(
        "^(?:打开\\s*|(?:open|launch)\\s+(?:the\\s+)?(?:app\\s+)?)(.+)$", Pattern.CASE_INSENSITIVE);

    static boolean execute(Context context, String transcript) throws Exception {
        String text = transcript.trim().replaceFirst("(?i)^(?:请|帮我|please\\s+)", "").replaceFirst("[。！？.!?]+$", "").trim();
        if (VoiceAccessibilityService.actionFor(text) >= 0) {
            try (WorkerBinding binding = new WorkerBinding(context, LocalSpeechService.class)) {
                return ILocalSpeech.Stub.asInterface(binding.await()).accessibilityAction(text);
            }
        }
        // A generic launcher followed by a search targets the search activity directly.
        text = text.replaceFirst("(?i)^(?:open(?: (?:an? |the )?app)?|打开应用)[，,、 ]*(?=(?:百度|谷歌|必应|搜索|search|bing|google|baidu))", "");
        // With a mixed utterance the recognizer can split the launcher's English app name.
        // An explicit Chinese search clause still owns its query.
        text = text.replaceFirst("(?i)^open(?: +[a-z]+){0,3}[，,、 ]*(?=(?:(?:百度|谷歌|必应|必應) *)?搜索)", "");
        Matcher search = SEARCH.matcher(text);
        if (!search.matches()) search = ENGLISH_SEARCH.matcher(text);
        Matcher open = OPEN_APP.matcher(text);
        Intent intent;
        if (search.matches()) {
            String engine = search.group(1), query = search.group(2).trim();
            if (query.matches("[零〇一二三四五六七八九]+")) {
                StringBuilder digits = new StringBuilder();
                for (char digit : query.toCharArray()) digits.append("零一二三四五六七八九".indexOf(digit == '〇' ? '零' : digit));
                query = digits.toString();
            }
            String url = "https://www.baidu.com/s?wd=";
            if ("谷歌".equals(engine) || "google".equalsIgnoreCase(engine)) url = "https://www.google.com/search?q=";
            if ("必应".equals(engine) || "必應".equals(engine) || "bing".equalsIgnoreCase(engine)) url = "https://www.bing.com/search?q=";
            intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url + Uri.encode(query)));
        } else if (text.matches("(?i)(?:(?:look(?: at)?|check|show|open) (?:my |the )?(?:e-?mail|mail|inbox)|(?:打开|查看)(?:我的)?(?:邮件|邮箱))")) {
            intent = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL);
        } else if (text.matches("(?i)(?:open|launch) (?:an? |the )?app")) {
            Intent apps = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            intent = Intent.createChooser(apps, null);
        } else if (text.matches("(?i)(打开|查看)(相册|图库)|open (?:the )?(?:gallery|photos)")) {
            intent = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_GALLERY);
        } else if (text.matches("(?i)(打开|查看)日历|(?:open|show) (?:my |the )?calendar")) {
            intent = new Intent(Intent.ACTION_VIEW, CalendarContract.CONTENT_URI.buildUpon()
                .appendPath("time").appendPath(Long.toString(System.currentTimeMillis())).build());
        } else if (text.matches("(?i)打开浏览器|open (?:the )?browser")) {
            intent = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER);
        } else if (text.matches("(?i)(?:查看|打开|查询)天气|(?:check|show|open) (?:the )?weather")) {
            intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.weather.com.cn/"));
        } else if (text.matches("(?i)(?:打开\\s*|(?:open|enable|turn on) )(?:wi-?fi|无线网络)")) {
            WifiManager wifi = context.getApplicationContext().getSystemService(WifiManager.class);
            try {
                if (wifi != null && (wifi.isWifiEnabled() || wifi.setWifiEnabled(true))) return true;
            } catch (SecurityException restricted) { /* Delegate to the system Wi-Fi panel below. */ }
            intent = new Intent(android.os.Build.VERSION.SDK_INT >= 29 ? Settings.Panel.ACTION_WIFI : Settings.ACTION_WIFI_SETTINGS);
            if (intent.resolveActivity(context.getPackageManager()) == null) intent = new Intent(Settings.ACTION_WIFI_SETTINGS);
        } else if (text.matches("(?i)(?:调高|提高|增大|调低|降低|减小)音量|(?:volume (?:up|down)|(?:raise|increase|lower|decrease) (?:the )?volume)")) {
            AudioManager audio = context.getSystemService(AudioManager.class);
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, text.matches("(?i)(?:调低|降低|减小|lower |decrease ).*|volume down")
                ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
            return true;
        } else if (open.matches()) {
            String label = open.group(1).trim();
            android.content.pm.PackageManager packages = context.getPackageManager();
            Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            android.content.pm.ActivityInfo match = null;
            for (android.content.pm.ResolveInfo app : packages.queryIntentActivities(launcher, 0)) {
                if (!label.equalsIgnoreCase(app.loadLabel(packages).toString().trim())) continue;
                if (match != null && !match.packageName.equals(app.activityInfo.packageName))
                    throw new IllegalArgumentException("多个应用使用名称“" + label + "”");
                match = app.activityInfo;
            }
            if (match == null) return false;
            intent = launcher.setClassName(match.packageName, match.name);
        } else return false;
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        return true;
    }
}
