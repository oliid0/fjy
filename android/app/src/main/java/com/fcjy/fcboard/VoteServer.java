package com.fcjy.fcboard;

import android.content.res.AssetManager;
import fi.iki.elonen.NanoHTTPD;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** apkxa Vote IndexController: one current ballot per device; replacing a ballot never adds a voter. */
final class VoteServer extends NanoHTTPD {
    final String token = UUID.randomUUID().toString().replace("-", "");
    private static final Pattern ASSET = Pattern.compile("(?:src|href)=\"(?:\\./|/)?assets/([A-Za-z0-9_.-]+\\.(?:js|css))\"");
    private final AssetManager assets;
    private final Set<String> pageAssets = new HashSet<>();
    private final String page;
    private final String topic;
    private final JSONArray options;
    private final boolean multiple;
    private boolean accepting = true;
    private final Map<String, Set<Integer>> ballots = new HashMap<>();
    VoteServer(AssetManager assets, String topic, JSONArray options, boolean multiple) throws Exception {
        super("0.0.0.0", 0);
        if (topic == null || topic.trim().isEmpty() || topic.length() > 200 || options == null || options.length() < 2 || options.length() > 8) throw new IllegalArgumentException("Enter a topic and 2-8 options");
        for (int i = 0; i < options.length(); i++) {
            Object item = options.get(i);
            if (!(item instanceof String) || ((String) item).trim().isEmpty() || ((String) item).length() > 120) throw new IllegalArgumentException("Each option must contain 1-120 characters");
        }
        this.assets = assets;
        JSONObject localization = PageLocalization.snapshot();
        try (InputStream input = assets.open("public/vote.html")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            String html = output.toString("UTF-8");
            Matcher matcher = ASSET.matcher(html);
            while (matcher.find()) pageAssets.add(matcher.group(1));
            if (pageAssets.stream().noneMatch(name -> name.endsWith(".js"))) {
                throw new IllegalStateException("Voting page is unavailable");
            }
            this.page = PageLocalization.render(
                html.replaceAll("=\"(?:\\./|/)?assets/", "=\"./assets/"),
                localization);
        }
        this.topic = topic.trim(); this.options = new JSONArray(options.toString()); this.multiple = multiple;
    }
    synchronized void setAccepting(boolean value) { accepting = value; }
    synchronized JSONObject snapshot(String voter) throws Exception {
        JSONArray counts = new JSONArray();
        for (int i = 0; i < options.length(); i++) { int count = 0; for (Set<Integer> ballot : ballots.values()) if (ballot.contains(i)) count++; counts.put(count); }
        return new JSONObject().put("topic", topic).put("options", options).put("multiple", multiple).put("accepting", accepting)
            .put("participants", ballots.size()).put("counts", counts).put("selection", new JSONArray(ballots.getOrDefault(voter, java.util.Collections.emptySet())));
    }
    synchronized void submit(String voter, JSONArray choices) throws Exception {
        if (!accepting) throw new IllegalStateException("Voting ended");
        if (voter == null || !voter.matches("[a-f0-9]{32}")) throw new IllegalArgumentException("Reopen the voting page");
        if (choices == null || choices.length() < 1 || choices.length() > options.length() || (!multiple && choices.length() != 1)) throw new IllegalArgumentException("Choose valid options");
        Set<Integer> result = new HashSet<>();
        for (int i = 0; i < choices.length(); i++) {
            Object value = choices.get(i);
            if (!(value instanceof Number)) throw new IllegalArgumentException("Invalid option");
            int choice = ((Number) value).intValue();
            if (((Number) value).doubleValue() != choice || choice < 0 || choice >= options.length() || !result.add(choice)) throw new IllegalArgumentException("Invalid option");
        }
        if (!ballots.containsKey(voter) && ballots.size() >= 5000) throw new IllegalStateException("The participant limit was reached");
        ballots.put(voter, result);
    }
    private Response json(Response.Status status, JSONObject value) {
        Response response = newFixedLengthResponse(status, "application/json; charset=utf-8", value.toString());
        response.addHeader("Cache-Control", "no-store"); response.addHeader("X-Content-Type-Options", "nosniff"); return response;
    }
    private String cookie(IHTTPSession session) {
        for (String item : session.getHeaders().getOrDefault("cookie", "").split(";")) {
            String value = item.trim(); if (value.matches("fcvote=[a-f0-9]{32}")) return value.substring(7);
        }
        return null;
    }
    @Override public Response serve(IHTTPSession session) {
        String root = "/" + token;
        if (!session.getUri().equals(root) && !session.getUri().startsWith(root + "/")) return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not found");
        try {
            String voter = cookie(session);
            String path = session.getUri().substring(root.length());
            if (path.isEmpty() && session.getMethod() == Method.GET) {
                Response redirect = newFixedLengthResponse(Response.Status.REDIRECT, "text/plain", "");
                redirect.addHeader("Location", root + "/");
                return redirect;
            }
            if (path.equals("/") && session.getMethod() == Method.GET) {
                Response response = newFixedLengthResponse(Response.Status.OK, "text/html; charset=utf-8", page);
                if (voter == null) response.addHeader("Set-Cookie", "fcvote=" + UUID.randomUUID().toString().replace("-", "") + "; Path=" + root + "; HttpOnly; SameSite=Strict");
                response.addHeader("Cache-Control", "no-store");
                response.addHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
                return response;
            }
            if (path.startsWith("/assets/") && session.getMethod() == Method.GET) {
                String asset = path.substring("/assets/".length());
                if (!pageAssets.contains(asset)) return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not found");
                Response response = newChunkedResponse(Response.Status.OK,
                    asset.endsWith(".css") ? "text/css" : "text/javascript", assets.open("public/assets/" + asset));
                response.addHeader("X-Content-Type-Options", "nosniff");
                return response;
            }
            if (path.equals("/api") && session.getMethod() == Method.GET) return json(Response.Status.OK, snapshot(voter));
            if (path.equals("/vote") && session.getMethod() == Method.POST) {
                String origin = session.getHeaders().get("origin");
                if (origin != null && !origin.equals("http://" + session.getHeaders().get("host"))) throw new IllegalArgumentException("Invalid request origin");
                int length = Integer.parseInt(session.getHeaders().getOrDefault("content-length", "0"));
                if (length < 1 || length > 4096) throw new IllegalArgumentException("Invalid request size");
                byte[] body = new byte[length]; int offset = 0;
                while (offset < length) { int count = session.getInputStream().read(body, offset, length - offset); if (count < 0) throw new IllegalArgumentException("Incomplete request"); offset += count; }
                submit(voter, new JSONObject(new String(body, StandardCharsets.UTF_8)).getJSONArray("choices"));
                return json(Response.Status.OK, snapshot(voter));
            }
            return newFixedLengthResponse(Response.Status.METHOD_NOT_ALLOWED, "text/plain", "Method not allowed");
        } catch (Exception error) {
            try { return json(error instanceof IllegalStateException ? Response.Status.CONFLICT : Response.Status.BAD_REQUEST, new JSONObject().put("error", error.getMessage())); }
            catch (Exception ignored) { return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", "Vote failed"); }
        }
    }
}
