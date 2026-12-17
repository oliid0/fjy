package com.fcjy.fcboard;

import android.content.Context;
import android.content.Intent;
import android.os.Process;
import android.os.SystemClock;
import com.airplay.util.NetworkUtils;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.net.InetAddress;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Native collaboration uses background threads in the editor process. */
@CapacitorPlugin(name = "FcboardNetwork")
public final class NetworkPlugin extends Plugin {
    private static final MediaType JSON = MediaType.get("application/json");
    private final ScheduledThreadPoolExecutor worker = new ScheduledThreadPoolExecutor(1, task -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-collaboration"));
    private final Map<String, Call> cloudCalls = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private final LanPeerClient peers = new LanPeerClient(event -> {
        if (closed) return;
        try { notifyListeners("peer", JSObject.fromJSONObject(event)); }
        catch (org.json.JSONException ignored) { }
    });
    private LanServer server;
    private LanDiscovery discovery;
    private OkHttpClient cloud;
    private String roomToken;
    private String roomCode;

    private interface Operation { void run() throws Exception; }
    private void run(PluginCall call, Operation operation) {
        try {
            worker.execute(() -> {
                if (closed) { call.reject("Collaboration is closed"); return; }
                try { operation.run(); }
                catch (Exception error) { call.reject(error.getMessage(), error); }
            });
        } catch (RejectedExecutionException error) {
            call.reject("Collaboration is closed", error);
        }
    }

    /** Prefer real Wi-Fi/Ethernet link addresses, never a VPN or cellular interface. */
    static List<String> lanAddresses(Context context) throws Exception {
        List<String> addresses = new ArrayList<>();
        for (NetworkUtils.LanLink link : NetworkUtils.lanLinks(context)) addresses.add(link.getAddress().getHostAddress());
        return addresses;
    }

    private LanDiscovery discovery() {
        if (discovery == null) discovery = new LanDiscovery(getContext());
        return discovery;
    }

    private LanServer requireHost() {
        if (server == null) throw new IllegalStateException("Collaboration is not active");
        return server;
    }

    private JSObject hostInfo(List<String> addresses) {
        JSArray urls = new JSArray();
        for (String address : addresses) {
            urls.put("http://" + address + ":" + requireHost().getListeningPort() + "/#lan=" + roomToken);
        }
        return new JSObject().put("sharing", true).put("urls", urls).put("code", roomCode);
    }

    @PluginMethod public void startCollaboration(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> startCollaboration(call))) return;
        run(call, () -> {
            if (server != null) throw new IllegalStateException("Collaboration is already active");
            Context context = getContext().getApplicationContext();
            List<String> addresses = lanAddresses(context);
            if (addresses.isEmpty()) throw new IllegalStateException("Connect both devices to the same LAN using Wi-Fi or Ethernet");
            LanServer opened = new LanServer(path -> context.getAssets().open("public/" + path), message -> {
                if (closed) return;
                try { notifyListeners("message", JSObject.fromJSONObject(message)); }
                catch (org.json.JSONException ignored) { }
            });
            server = opened;
            try {
                opened.start(30000, true);
                roomToken = opened.startRoom(call.getObject("scene", new JSObject()));
                roomCode = LanDiscovery.createCode();
                JSObject result = hostInfo(addresses);
                NetworkSessionService.stopSession = () -> stopFromNotification(opened);
                context.startForegroundService(new Intent(context, NetworkSessionService.class));
                discovery().advertise(roomCode, roomToken, opened.getListeningPort(), addresses.get(0),
                    () -> run(call, () -> {
                        if (server == opened) call.resolve(result);
                        else call.reject("Collaboration cancelled");
                    }), failure -> run(call, () -> {
                        if (server == opened) stopHost();
                        call.reject(failure);
                    }));
            } catch (Exception error) {
                stopHost();
                throw error;
            }
        });
    }

    private void stopFromNotification(LanServer opened) {
        try {
            worker.execute(() -> {
                if (server != opened || closed) return;
                stopHost();
                notifyListeners("message", new JSObject().put("kind", "ended"));
            });
        } catch (RejectedExecutionException ignored) { }
    }

    private void stopHost() {
        LanServer closing = server;
        server = null;
        if (closing == null) return;
        NetworkSessionService.stopSession = null;
        if (discovery != null) discovery.stopAdvertising();
        closing.stopRoom();
        closing.stop();
        Context context = getContext().getApplicationContext();
        context.stopService(new Intent(context, NetworkSessionService.class));
    }

    @PluginMethod public void stopCollaboration(PluginCall call) {
        run(call, () -> { stopHost(); call.resolve(); });
    }

    @PluginMethod public void collaborationInfo(PluginCall call) {
        run(call, () -> call.resolve(server == null
            ? new JSObject().put("sharing", false).put("urls", new JSArray())
            : hostInfo(lanAddresses(getContext()))));
    }

    @PluginMethod public void setCollaborationPassword(PluginCall call) {
        run(call, () -> { requireHost().setPassword(call.getString("password", "")); call.resolve(); });
    }

    @PluginMethod public void sendScene(PluginCall call) {
        run(call, () -> { requireHost().publish(call.getString("message", ""), null); call.resolve(); });
    }

    @PluginMethod public void getScene(PluginCall call) {
        run(call, () -> call.resolve(JSObject.fromJSONObject(requireHost().snapshotRoom())));
    }

    @PluginMethod public void connectPeer(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> connectPeer(call))) return;
        run(call, () -> { peers.connect(call.getString("id", ""), call.getString("url", "")); call.resolve(); });
    }

    @PluginMethod public void sendPeer(PluginCall call) {
        run(call, () -> sendPeer(call, Long.MAX_VALUE, SystemClock.uptimeMillis() + 5000));
    }

    private void sendPeer(PluginCall call, long previous, long deadline) throws Exception {
        String id = call.getString("id", "");
        long queued = peers.bufferedBytes(id);
        if (queued > 256 * 1024) {
            long now = SystemClock.uptimeMillis();
            long nextDeadline = queued < previous ? now + 5000 : deadline;
            if (now >= nextDeadline) throw new IOException("Collaboration send timed out");
            worker.schedule(() -> {
                if (closed) return;
                try { sendPeer(call, queued, nextDeadline); }
                catch (Exception error) { call.reject(error.getMessage(), error); }
            }, 16, TimeUnit.MILLISECONDS);
            return;
        }
        peers.send(id, call.getString("text", ""));
        call.resolve();
    }

    @PluginMethod public void closePeer(PluginCall call) {
        run(call, () -> { peers.disconnect(call.getString("id", "")); call.resolve(); });
    }

    @PluginMethod public void resolveCollaborationCode(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> resolveCollaborationCode(call))) return;
        run(call, () -> discovery().resolve(call.getString("id", ""), call.getString("code", ""),
            url -> call.resolve(new JSObject().put("url", url)), call::reject));
    }

    @PluginMethod public void cancelCollaborationLookup(PluginCall call) {
        run(call, () -> { if (discovery != null) discovery.cancel(call.getString("id", "")); call.resolve(); });
    }

    @PluginMethod public void cloudRequest(PluginCall call) {
        run(call, () -> requestCloud(call));
    }

    private void requestCloud(PluginCall call) throws Exception {
        URI address = new URI(call.getString("url", ""));
        String method = call.getString("method", ""), host = address.getHost(), path = address.getPath();
        boolean local = host != null && ("localhost".equals(host) || (host.matches("[0-9.]+") && isLocalAddress(host)));
        if (host == null || address.getUserInfo() != null || address.getRawQuery() != null || address.getRawFragment() != null ||
            !("https".equals(address.getScheme()) || (local && "http".equals(address.getScheme()))) ||
            !("POST".equals(method) && "/rooms".equals(path) ||
              "PUT".equals(method) && path.matches("/rooms/[a-f0-9]{32}/password") ||
              "DELETE".equals(method) && path.matches("/rooms/[a-f0-9]{32}"))) {
            throw new IllegalArgumentException("Invalid collaboration service address");
        }
        if (cloud == null) {
            cloud = new OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS)
                .followRedirects(false).followSslRedirects(false).build();
        }
        String payload = call.getString("body");
        RequestBody body = payload == null ? null : RequestBody.create(payload, JSON);
        Request request = new Request.Builder().url(address.toString()).method(method, body)
            .header("Authorization", "Bearer " + call.getString("key", "")).build();
        String id = call.getString("id", "");
        Call pending = cloud.newCall(request);
        if (id.isEmpty() || cloudCalls.putIfAbsent(id, pending) != null) throw new IllegalStateException("Invalid collaboration request ID");
        pending.enqueue(new Callback() {
            @Override public void onFailure(Call network, IOException error) {
                cloudCalls.remove(id, network);
                if (!closed) call.reject(error.getMessage(), error);
            }
            @Override public void onResponse(Call network, Response response) {
                try (Response result = response) {
                    if (closed) return;
                    if (result.body() == null || result.body().source().request(1024 * 1024)) throw new IOException("Invalid collaboration service response");
                    call.resolve(new JSObject().put("status", result.code()).put("body", result.body().string()));
                } catch (Exception error) { call.reject(error.getMessage(), error); }
                finally { cloudCalls.remove(id, network); }
            }
        });
    }

    @PluginMethod public void cancelCloudRequest(PluginCall call) {
        run(call, () -> {
            Call network = cloudCalls.get(call.getString("id", ""));
            if (network != null) network.cancel();
            call.resolve();
        });
    }

    private static boolean isLocalAddress(String host) throws IOException {
        InetAddress address = InetAddress.getByName(host);
        return address.isSiteLocalAddress() || address.isLoopbackAddress();
    }

    @Override protected void handleOnDestroy() {
        closed = true;
        worker.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
        worker.execute(() -> {
            stopHost();
            peers.close();
            if (discovery != null) discovery.close();
            if (cloud != null) {
                cloud.dispatcher().cancelAll();
                cloud.connectionPool().evictAll();
                cloud.dispatcher().executorService().shutdown();
            }
        });
        worker.shutdown();
    }
}
