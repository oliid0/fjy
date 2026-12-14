package com.fcjy.fcboard;

import android.os.SystemClock;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.security.MessageDigest;
import java.util.EnumMap;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.FormBody;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONArray;
import org.json.JSONObject;

/** Drive sessions and file transfers run in the private media process. */
final class BoardCloudDrive {
    enum Provider {
        baidu(BuildConfig.FCBOARD_BAIDU_DRIVE_CLIENT_ID, BuildConfig.FCBOARD_BAIDU_DRIVE_CLIENT_SECRET, "basic,netdisk"),
        google(BuildConfig.FCBOARD_GOOGLE_DRIVE_CLIENT_ID, BuildConfig.FCBOARD_GOOGLE_DRIVE_CLIENT_SECRET,
            "https://www.googleapis.com/auth/drive.file"),
        onedrive(BuildConfig.FCBOARD_ONEDRIVE_CLIENT_ID, "", "https://graph.microsoft.com/Files.ReadWrite offline_access");

        final String clientId, secret, scope;
        Provider(String clientId, String secret, String scope) {
            this.clientId = clientId;
            this.secret = secret;
            this.scope = scope;
        }

        boolean configured() {
            return !clientId.isEmpty() && (this == onedrive || !secret.isEmpty()) &&
                (this != baidu || safeName(BuildConfig.FCBOARD_BAIDU_DRIVE_APP_NAME));
        }
    }

    private static final String DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
    private static final String GOOGLE_AUTH = "https://oauth2.googleapis.com";
    private static final String GOOGLE_API = "https://www.googleapis.com/drive/v3/files";
    private static final String MICROSOFT_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0";
    private static final String GRAPH = "https://graph.microsoft.com/v1.0/me/drive";
    private static final String BAIDU_AUTH = "https://openapi.baidu.com/oauth/2.0";
    private static final String BAIDU_API = "https://pan.baidu.com/rest/2.0/xpan";
    private static final MediaType BINARY = MediaType.get("application/octet-stream");
    private static final MediaType JSON = MediaType.get("application/json");
    private static final int BAIDU_BLOCK = 4 * 1024 * 1024;
    private static final int GRAPH_BLOCK = 16 * 320 * 1024;

    private final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(120, TimeUnit.SECONDS).readTimeout(40, TimeUnit.SECONDS)
        .writeTimeout(40, TimeUnit.SECONDS).build();
    private final EnumMap<Provider, Session> sessions = new EnumMap<>(Provider.class);

    static final class Operation {
        private volatile boolean cancelled;
        private volatile Call current;

        void cancel() {
            cancelled = true;
            Call call = current;
            if (call != null) call.cancel();
        }

        void check() throws IOException {
            if (cancelled) throw new IOException("DRIVE_CANCELLED");
        }

        Response send(OkHttpClient client, Request request) throws IOException {
            current = client.newCall(request);
            check();
            return current.execute();
        }
    }

    private static final class Session {
        String access = "", refresh = "", deviceCode = "", verificationUrl = "";
        long expires, deviceExpires, nextPoll;
        int interval;
    }

    synchronized JSObject status() {
        JSObject status = new JSObject();
        for (Provider provider : Provider.values()) {
            Session session = sessions.get(provider);
            boolean connected = session != null && (!session.refresh.isEmpty() ||
                (!session.access.isEmpty() && session.expires > SystemClock.elapsedRealtime()));
            status.put(provider.name(), new JSObject().put("available", provider.configured())
                .put("connected", connected));
        }
        return status;
    }

    synchronized JSObject start(Provider provider, Operation operation) throws Exception {
        if (!provider.configured()) throw new IOException("DRIVE_NOT_CONFIGURED");
        Request request;
        if (provider == Provider.baidu) {
            request = get(url(BAIDU_AUTH + "/device/code", "response_type", "device_code",
                "client_id", provider.clientId, "scope", provider.scope), "");
        } else {
            String endpoint = provider == Provider.google ? GOOGLE_AUTH + "/device/code" : MICROSOFT_AUTH + "/devicecode";
            request = post(url(endpoint), form("client_id", provider.clientId, "scope", provider.scope), "");
        }
        JSONObject data = json(operation, request);
        String verification = data.optString("verification_uri", data.optString("verification_url"));
        HttpUrl link = https(verification);
        String host = link.host();
        boolean owned = provider == Provider.baidu ? domain(host, "baidu.com") :
            provider == Provider.google ? domain(host, "google.com") : domain(host, "microsoft.com");
        if (!owned) throw new IOException("DRIVE_INVALID_RESPONSE");

        Session session = new Session();
        session.deviceCode = data.getString("device_code");
        session.verificationUrl = link.toString();
        session.interval = Math.max(1, data.optInt("interval", 5));
        long now = SystemClock.elapsedRealtime();
        long seconds = data.getLong("expires_in");
        String code = data.getString("user_code");
        if (seconds <= 0 || seconds > 3600 || code.isEmpty() || session.deviceCode.isEmpty()) {
            throw new IOException("DRIVE_INVALID_RESPONSE");
        }
        session.deviceExpires = now + seconds * 1000;
        session.nextPoll = now + session.interval * 1000L;
        operation.check();
        sessions.put(provider, session);
        return new JSObject().put("code", code).put("url", session.verificationUrl)
            .put("pollAfter", session.interval);
    }

    synchronized String verificationUrl(Provider provider) throws IOException {
        Session session = sessions.get(provider);
        if (session == null || session.deviceExpires <= SystemClock.elapsedRealtime()) {
            throw new IOException("DRIVE_LOGIN_EXPIRED");
        }
        return session.verificationUrl;
    }

    synchronized void disconnect(Provider provider) {
        sessions.remove(provider);
    }

    synchronized JSObject poll(Provider provider, Operation operation) throws Exception {
        Session session = sessions.get(provider);
        long now = SystemClock.elapsedRealtime();
        if (session == null || session.deviceExpires <= now) throw new IOException("DRIVE_LOGIN_EXPIRED");
        if (session.nextPoll > now) {
            return new JSObject().put("connected", false).put("pollAfter", (session.nextPoll - now + 999) / 1000);
        }
        Request request = tokenRequest(provider, false, session.deviceCode);
        JSONObject data;
        try (Response response = operation.send(http, request)) {
            data = readJson(response);
            String error = data.optString("error");
            if ("authorization_pending".equals(error) || "slow_down".equals(error)) {
                if ("slow_down".equals(error)) session.interval += 5;
                session.nextPoll = SystemClock.elapsedRealtime() + session.interval * 1000L;
                return new JSObject().put("connected", false).put("pollAfter", session.interval);
            }
            if ("expired_token".equals(error) || "code_expired".equals(error)) {
                throw new IOException("DRIVE_LOGIN_EXPIRED");
            }
            if ("access_denied".equals(error) || "authorization_declined".equals(error)) {
                throw new IOException("DRIVE_LOGIN_DENIED");
            }
            requireSuccess(response, data);
        }
        operation.check();
        setToken(session, data);
        session.deviceCode = "";
        session.verificationUrl = "";
        session.deviceExpires = 0;
        return new JSObject().put("connected", true);
    }

    private Request tokenRequest(Provider provider, boolean refresh, String value) {
        if (provider == Provider.baidu) {
            return get(url(BAIDU_AUTH + "/token", "client_id", provider.clientId,
                "client_secret", provider.secret, "grant_type", refresh ? "refresh_token" : "device_token",
                refresh ? "refresh_token" : "code", value), "");
        }
        FormBody.Builder fields = new FormBody.Builder().add("client_id", provider.clientId)
            .add("grant_type", refresh ? "refresh_token" : DEVICE_GRANT)
            .add(refresh ? "refresh_token" : "device_code", value);
        if (provider == Provider.google) fields.add("client_secret", provider.secret);
        String endpoint = provider == Provider.google ? GOOGLE_AUTH : MICROSOFT_AUTH;
        return post(url(endpoint + "/token"), fields.build(), "");
    }

    private static void setToken(Session session, JSONObject data) throws Exception {
        String access = data.getString("access_token");
        long lifetime = data.getLong("expires_in");
        if (access.isEmpty() || lifetime <= 0 || lifetime > 365L * 24 * 3600) {
            throw new IOException("DRIVE_INVALID_RESPONSE");
        }
        session.access = access;
        session.refresh = data.optString("refresh_token", session.refresh);
        session.expires = SystemClock.elapsedRealtime() + lifetime * 1000;
    }

    synchronized private String token(Provider provider, Operation operation) throws Exception {
        Session session = sessions.get(provider);
        if (session == null) throw new IOException("DRIVE_LOGIN_REQUIRED");
        if (session.expires > SystemClock.elapsedRealtime() + 30000) return session.access;
        if (session.refresh.isEmpty()) throw new IOException("DRIVE_LOGIN_REQUIRED");
        try {
            setToken(session, json(operation, tokenRequest(provider, true, session.refresh)));
            return session.access;
        } catch (IOException error) {
            if ("DRIVE_LOGIN_REQUIRED".equals(error.getMessage())) sessions.remove(provider);
            throw error;
        }
    }

    JSObject list(Provider provider, String folder, String cursor, Operation operation) throws Exception {
        String token = token(provider, operation);
        JSONObject data;
        JSONArray entries;
        String next;
        switch (provider) {
            case google:
                String parent = folder.isEmpty() ? "root" : itemId(folder);
                data = json(operation, get(url(GOOGLE_API, "q", "trashed = false and '" + parent + "' in parents",
                    "fields", "nextPageToken,files(id,name,mimeType)", "pageSize", "200",
                    "orderBy", "folder,name_natural", "pageToken", cursor.isEmpty() ? null : cursor), token));
                entries = data.getJSONArray("files");
                next = data.optString("nextPageToken");
                break;
            case onedrive:
                HttpUrl children = graphFolder(folder).addPathSegment("children").build();
                HttpUrl page = cursor.isEmpty() ? children.newBuilder().addQueryParameter("$top", "200")
                    .addQueryParameter("$select", "id,name,file,folder").build() : https(cursor);
                if (!page.host().equals(children.host())) throw new IOException("DRIVE_INVALID_RESPONSE");
                data = json(operation, get(page, token));
                entries = data.getJSONArray("value");
                next = data.optString("@odata.nextLink");
                break;
            default:
                int start = cursor.isEmpty() ? 0 : Integer.parseInt(cursor);
                if (start < 0) throw new IOException("DRIVE_INVALID_RESPONSE");
                try (Response response = operation.send(http, get(xpan("file", "list", token,
                    "dir", baiduFolder(folder), "start", Integer.toString(start), "limit", "200", "web", "1"), ""))) {
                    data = readJson(response);
                    if (data.optInt("errno") == -9 && folder.isEmpty()) {
                        return new JSObject().put("entries", new JSONArray());
                    }
                    requireSuccess(response, data);
                }
                entries = data.getJSONArray("list");
                next = entries.length() == 200 ? Integer.toString(start + entries.length()) : "";
        }
        JSONArray visible = new JSONArray();
        for (int i = 0; i < entries.length(); i++) {
            JSONObject entry = entries.getJSONObject(i);
            boolean directory;
            String name, id;
            switch (provider) {
                case google:
                    directory = "application/vnd.google-apps.folder".equals(entry.optString("mimeType"));
                    name = entry.getString("name");
                    id = entry.getString("id");
                    break;
                case onedrive:
                    directory = entry.optJSONObject("folder") != null;
                    if (!directory && entry.optJSONObject("file") == null) continue;
                    name = entry.getString("name");
                    id = entry.getString("id");
                    break;
                default:
                    directory = entry.optInt("isdir") == 1;
                    name = entry.getString("server_filename");
                    id = entry.getString(directory ? "path" : "fs_id");
            }
            if (directory || !name.isEmpty()) {
                visible.put(new JSONObject().put("id", id).put("name", name).put("folder", directory));
            }
        }
        return new JSObject().put("entries", visible).put("next", next);
    }

    void upload(Provider provider, String folder, String name, File file, Operation operation) throws Exception {
        if (!safeName(name) || file.length() <= 0) {
            throw new IOException("DRIVE_INVALID_NAME");
        }
        String token = token(provider, operation);
        String type = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(
            name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        if (type == null) type = name.endsWith(".bzd") ? "application/xml" : "application/octet-stream";
        switch (provider) {
            case google:
                JSONObject metadata = new JSONObject().put("name", name).put("mimeType", type);
                if (!folder.isEmpty()) metadata.put("parents", new JSONArray().put(itemId(folder)));
                Request create = request(url("https://www.googleapis.com/upload/drive/v3/files",
                    "uploadType", "resumable"), token)
                    .header("X-Upload-Content-Type", type)
                    .header("X-Upload-Content-Length", Long.toString(file.length())).post(body(metadata)).build();
                HttpUrl upload;
                try (Response response = operation.send(http, create)) {
                    checkHttp(response);
                    upload = https(response.header("Location", ""));
                    if (!domain(upload.host(), "googleapis.com")) throw new IOException("DRIVE_INVALID_RESPONSE");
                }
                try (Response response = operation.send(http, request(upload, token)
                    .put(RequestBody.create(file, MediaType.get(type))).build())) {
                    checkHttp(response);
                }
                break;
            case onedrive:
                HttpUrl parentFolder = graphFolder(folder).build();
                HttpUrl endpoint = parentFolder.newBuilder().encodedPath(parentFolder.encodedPath() + ":/")
                    .addPathSegment(name + ":").addPathSegment("createUploadSession").build();
                JSONObject item = new JSONObject().put("@microsoft.graph.conflictBehavior", "rename").put("name", name);
                HttpUrl target = https(json(operation, post(endpoint, body(new JSONObject().put("item", item)), token))
                    .getString("uploadUrl"));
                if (!microsoftFileHost(target.host())) throw new IOException("DRIVE_INVALID_RESPONSE");
                long size = file.length();
                try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
                    byte[] block = new byte[(int) Math.min(GRAPH_BLOCK, size)];
                    for (long start = 0; start < size; start += block.length) {
                        operation.check();
                        int length = (int) Math.min(block.length, size - start);
                        input.readFully(block, 0, length);
                        Request put = request(target, "")
                            .header("Content-Range", "bytes " + start + "-" + (start + length - 1) + "/" + size)
                            .put(RequestBody.create(block, BINARY, 0, length)).build();
                        try (Response response = operation.send(http, put)) {
                            checkHttp(response);
                            boolean finished = start + length == size;
                            if (finished != (response.code() != 202)) throw new IOException("DRIVE_INVALID_RESPONSE");
                        }
                    }
                }
                break;
            default:
                uploadBaidu(baiduFolder(folder) + "/" + name, file, token, operation);
        }
    }

    private void uploadBaidu(String path, File file, String token, Operation operation) throws Exception {
        long size = file.length();
        JSONArray hashes = new JSONArray();
        byte[] block = new byte[(int) Math.min(BAIDU_BLOCK, size)];
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            for (long offset = 0; offset < size; offset += block.length) {
                operation.check();
                int length = (int) Math.min(block.length, size - offset);
                input.readFully(block, 0, length);
                digest.update(block, 0, length);
                StringBuilder hex = new StringBuilder(32);
                for (byte value : digest.digest()) hex.append(Character.forDigit((value & 255) >> 4, 16))
                    .append(Character.forDigit(value & 15, 16));
                hashes.put(hex.toString());
            }
            String length = Long.toString(size);
            JSONObject prepared = json(operation, post(xpan("file", "precreate", token),
                form("path", path, "size", length, "isdir", "0", "autoinit", "1",
                    "block_list", hashes.toString(), "rtype", "1"), ""));
            // return_type=2 is Baidu's successful fast upload for existing content.
            if (prepared.optInt("return_type") == 2) return;
            String uploadId = prepared.getString("uploadid");
            JSONArray missing = prepared.getJSONArray("block_list");
            for (int i = 0; i < missing.length(); i++) {
                operation.check();
                int index = missing.getInt(i);
                if (index < 0 || index >= hashes.length()) throw new IOException("DRIVE_INVALID_RESPONSE");
                long offset = (long) index * BAIDU_BLOCK;
                int count = (int) Math.min(BAIDU_BLOCK, size - offset);
                input.seek(offset);
                input.readFully(block, 0, count);
                MultipartBody part = new MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("file", new File(path).getName(), RequestBody.create(block, BINARY, 0, count)).build();
                JSONObject result = json(operation, post(url("https://d.pcs.baidu.com/rest/2.0/pcs/superfile2",
                    "method", "upload", "access_token", token, "path", path, "uploadid", uploadId,
                    "partseq", Integer.toString(index), "type", "tmpfile"), part, ""));
                if (!hashes.getString(index).equalsIgnoreCase(result.optString("md5"))) {
                    throw new IOException("DRIVE_INVALID_RESPONSE");
                }
            }
            json(operation, post(xpan("file", "create", token), form("path", path, "size", length,
                "isdir", "0", "block_list", hashes.toString(), "uploadid", uploadId, "rtype", "1"), ""));
        }
    }

    Response open(Provider provider, String id, long offset, Operation operation) throws Exception {
        String token = token(provider, operation);
        Request initial;
        switch (provider) {
            case google:
                initial = get(url(GOOGLE_API).newBuilder().addPathSegment(itemId(id))
                    .addQueryParameter("alt", "media").build(), token);
                break;
            case onedrive:
                initial = get(graphFolder(itemId(id)).addPathSegment("content").build(), token);
                break;
            default:
                if (!id.matches("[0-9]{1,20}")) throw new IOException("DRIVE_INVALID_RESPONSE");
                JSONArray items = json(operation, get(xpan("multimedia", "filemetas", token,
                    "fsids", "[" + id + "]", "dlink", "1"), "")).getJSONArray("list");
                HttpUrl link = https(items.getJSONObject(0).getString("dlink"));
                if (!domain(link.host(), "baidu.com")) throw new IOException("DRIVE_INVALID_RESPONSE");
                initial = request(link.newBuilder().setQueryParameter("access_token", token).build(), "")
                    .header("User-Agent", "pan.baidu.com").build();
        }
        Request download = initial;
        for (int redirects = 0; redirects < 8; redirects++) {
            if (offset >= 0) download = download.newBuilder().header("Range", "bytes=" + offset + "-").build();
            Response response = operation.send(transfers, download);
            if (!response.isRedirect()) {
                try {
                    checkHttp(response);
                    return response;
                } catch (Exception error) {
                    response.close();
                    throw error;
                }
            }
            try (Response redirect = response) {
                HttpUrl target = https(download.url().resolve(redirect.header("Location", "")));
                boolean allowed = provider == Provider.onedrive ? microsoftFileHost(target.host()) :
                    provider == Provider.google ? domain(target.host(), "googleusercontent.com") ||
                        domain(target.host(), "googleapis.com") : domain(target.host(), "baidu.com") ||
                        domain(target.host(), "baidupcs.com");
                if (!allowed) throw new IOException("DRIVE_INVALID_RESPONSE");
                Request.Builder follow = request(target, "");
                if (provider == Provider.baidu) follow.header("User-Agent", "pan.baidu.com");
                download = follow.build();
            }
        }
        throw new IOException("DRIVE_INVALID_RESPONSE");
    }

    private final OkHttpClient transfers = http.newBuilder().callTimeout(0, TimeUnit.MILLISECONDS).build();

    long download(Provider provider, String id, File file, Operation operation, long limit) throws Exception {
        try (Response response = open(provider, id, -1, operation)) {
            ResponseBody data = response.body();
            if (data == null || data.contentLength() > limit) throw new IOException("DRIVE_INVALID_FILE");
            try (InputStream input = data.byteStream()) {
                long total = copy(input, file, operation, limit);
                if (data.contentLength() >= 0 && total != data.contentLength()) throw new IOException("DRIVE_INVALID_FILE");
                return total;
            }
        }
    }

    static long copy(InputStream input, File file, Operation operation, long limit) throws IOException {
        try (FileOutputStream output = new FileOutputStream(file)) {
            return copy(input, output, operation, limit);
        }
    }

    static long copy(InputStream input, OutputStream output, Operation operation, long limit) throws IOException {
        byte[] buffer = new byte[65536];
        long total = 0;
        for (int count; (count = input.read(buffer)) != -1;) {
            operation.check();
            total += count;
            if (total > limit) throw new IOException("DRIVE_INVALID_FILE");
            output.write(buffer, 0, count);
        }
        if (total == 0) throw new IOException("DRIVE_INVALID_FILE");
        return total;
    }

    private static HttpUrl.Builder graphFolder(String id) throws IOException {
        HttpUrl.Builder path = url(GRAPH).newBuilder();
        return id.isEmpty() ? path.addPathSegment("root") : path.addPathSegment("items").addPathSegment(itemId(id));
    }

    private static String itemId(String id) throws IOException {
        if (!id.matches("[A-Za-z0-9_!.~-]{1,600}") || ".".equals(id) || "..".equals(id)) {
            throw new IOException("DRIVE_INVALID_RESPONSE");
        }
        return id;
    }

    private static boolean safeName(String name) {
        return !name.isEmpty() && name.length() <= 160 && !name.matches("(?s).*[\\\\/:*?\"<>|\\p{Cntrl}].*") &&
            !name.startsWith(" ") && !name.endsWith(" ") && !name.endsWith(".");
    }

    private static String baiduFolder(String id) throws IOException {
        String root = "/apps/" + BuildConfig.FCBOARD_BAIDU_DRIVE_APP_NAME;
        if (id.isEmpty()) return root;
        if (id.equals(root)) return id;
        if (!id.startsWith(root + "/") || id.length() > 1000) throw new IOException("DRIVE_INVALID_RESPONSE");
        for (String segment : id.substring(root.length() + 1).split("/", -1)) {
            if (!safeName(segment)) throw new IOException("DRIVE_INVALID_RESPONSE");
        }
        return id;
    }

    private static boolean microsoftFileHost(String host) {
        return domain(host, "1drv.com") || domain(host, "live.com") || domain(host, "sharepoint.com") ||
            domain(host, "microsoft.com") || domain(host, "onedrive.com");
    }

    private static boolean domain(String host, String root) {
        return host.equals(root) || host.endsWith("." + root);
    }

    private static HttpUrl https(String value) throws IOException {
        return https(HttpUrl.parse(value));
    }

    private static HttpUrl https(HttpUrl value) throws IOException {
        if (value == null || !value.isHttps() || value.port() != 443 ||
            !value.username().isEmpty() || !value.password().isEmpty()) {
            throw new IOException("DRIVE_INVALID_RESPONSE");
        }
        return value;
    }

    private static HttpUrl url(String endpoint, String... query) {
        HttpUrl.Builder result = HttpUrl.get(endpoint).newBuilder();
        for (int i = 0; i < query.length; i += 2) {
            if (query[i + 1] != null) result.addQueryParameter(query[i], query[i + 1]);
        }
        return result.build();
    }

    private static HttpUrl xpan(String type, String method, String token, String... extras) {
        HttpUrl.Builder url = url(BAIDU_API + "/" + type, "method", method, "access_token", token).newBuilder();
        for (int i = 0; i < extras.length; i += 2) url.addQueryParameter(extras[i], extras[i + 1]);
        return url.build();
    }

    private static FormBody form(String... fields) {
        FormBody.Builder form = new FormBody.Builder();
        for (int i = 0; i < fields.length; i += 2) form.add(fields[i], fields[i + 1]);
        return form.build();
    }

    private static RequestBody body(JSONObject data) {
        return RequestBody.create(data.toString(), JSON);
    }

    private static Request.Builder request(HttpUrl url, String token) {
        Request.Builder request = new Request.Builder().url(url);
        if (!token.isEmpty()) request.header("Authorization", "Bearer " + token);
        return request;
    }

    private static Request get(HttpUrl url, String token) {
        return request(url, token).get().build();
    }

    private static Request post(HttpUrl url, RequestBody data, String token) {
        return request(url, token).post(data).build();
    }

    private JSONObject json(Operation operation, Request request) throws Exception {
        try (Response response = operation.send(http, request)) {
            JSONObject data = readJson(response);
            requireSuccess(response, data);
            return data;
        }
    }

    private static JSONObject readJson(Response response) throws Exception {
        ResponseBody data = response.body();
        if (data == null) throw new IOException("DRIVE_INVALID_RESPONSE");
        int limit = 1024 * 1024;
        if (data.source().request(limit + 1L)) throw new IOException("DRIVE_INVALID_RESPONSE");
        return new JSONObject(data.string());
    }

    private static void checkHttp(Response response) throws IOException {
        if (response.code() == 401) throw new IOException("DRIVE_LOGIN_REQUIRED");
        if (!response.isSuccessful()) throw new IOException("DRIVE_HTTP " + response.code());
    }

    private static void requireSuccess(Response response, JSONObject data) throws IOException {
        if ("invalid_grant".equals(data.optString("error")) || data.optInt("errno") == -6) {
            throw new IOException("DRIVE_LOGIN_REQUIRED");
        }
        checkHttp(response);
        int error = data.optInt("errno", data.optInt("error_code", 0));
        if (error != 0) throw new IOException("DRIVE_SERVICE " + error);
        if (data.has("error")) throw new IOException("DRIVE_INVALID_RESPONSE");
    }
}
