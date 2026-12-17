package com.fcjy.fcboard;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Messenger;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

@CapacitorPlugin(name = "FcboardQuickTransfer", permissions = {
    @Permission(alias = "mtaNearby", strings = { Manifest.permission.BLUETOOTH_SCAN,
        Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE }),
    @Permission(alias = "mtaLegacy", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
})
public final class QuickTransferPlugin extends Plugin implements ServiceConnection {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Request> requests = new LinkedHashMap<>();
    private Messenger remote;
    private boolean bound, picking, saving;

    private static final class Request {
        final String method;
        final PluginCall call;
        final JSObject value;
        final Consumer<JSObject> callback;

        Request(String method, PluginCall call, JSObject value, Consumer<JSObject> callback) {
            this.method = method;
            this.call = call;
            this.value = value;
            this.callback = callback;
        }
    }

    private final Messenger events = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        Bundle data = message.getData();
        String id = data.getString("id", "");
        Request request = requests.remove(id);
        if (request != null) {
            String error = data.getString("error");
            try {
                if (error == null) request.callback.accept(SpeechMessage.read(data));
                else request.call.reject(error);
            } catch (Exception failure) { request.call.reject(failure.getMessage(), failure); }
        } else if (id.isEmpty() && bound) {
            try {
                JSObject value = SpeechMessage.read(data);
                notifyListeners("transfer", value);
            }
            catch (Exception ignored) { }
        }
        return true;
    }));

    private void request(String method, PluginCall call, JSObject value, Consumer<JSObject> success) {
        main.post(() -> {
            String id = UUID.randomUUID().toString();
            Request request = new Request(method, call, value, success);
            requests.put(id, request);
            if (remote != null) {
                send(id, request);
            } else if (!bound) {
                try {
                    Context context = getContext();
                    bound = context.bindService(new Intent(context, QuickTransferService.class),
                        this, Context.BIND_AUTO_CREATE);
                    if (!bound) releaseService("File transfer process unavailable");
                } catch (Exception error) {
                    releaseService(error.getMessage());
                }
            }
        });
    }

    private void send(String id, Request request) {
        try {
            Bundle data = new Bundle();
            data.putString("id", id);
            data.putString("method", request.method);
            SpeechMessage.put(getContext(), data, request.value);
            SpeechMessage.send(remote, events, data);
        } catch (Exception error) {
            requests.remove(id);
            request.call.reject(error.getMessage(), error);
        }
    }

    @Override public void onServiceConnected(ComponentName name, IBinder binder) {
        if (!bound) return;
        remote = new Messenger(binder);
        new LinkedHashMap<>(requests).forEach(this::send);
    }

    @Override public void onServiceDisconnected(ComponentName name) { releaseService("File transfer process ended"); }
    @Override public void onBindingDied(ComponentName name) { releaseService("File transfer process ended"); }
    @Override public void onNullBinding(ComponentName name) { releaseService("File transfer process unavailable"); }

    private void releaseService(String error) {
        remote = null;
        if (bound) {
            bound = false;
            getContext().unbindService(this);
        }
        ArrayList<Request> pending = new ArrayList<>(requests.values());
        requests.clear();
        for (Request request : pending) request.call.reject(error);
        saving = false;
        picking = false;
    }

    private void forward(String method, PluginCall call) {
        request(method, call, call.getData(), call::resolve);
    }

    private String bluetoothPermission() { return Build.VERSION.SDK_INT >= 31 ? "mtaNearby" : "mtaLegacy"; }

    @PluginMethod public void bluetooth(PluginCall call) {
        String permission = bluetoothPermission();
        PermissionState state = getPermissionState(permission);
        if (state == PermissionState.PROMPT || state == PermissionState.PROMPT_WITH_RATIONALE) {
            requestPermissionForAlias(permission, call, "bluetoothResult");
        } else {
            bluetoothResult(call);
        }
    }

    @PermissionCallback private void bluetoothResult(PluginCall call) {
        call.resolve(new JSObject().put("granted", getPermissionState(bluetoothPermission()) == PermissionState.GRANTED));
    }

    @PluginMethod public void start(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> start(call))) return;
        call.getData().put("bluetooth", getPermissionState(bluetoothPermission()) == PermissionState.GRANTED);
        forward("start", call);
    }

    @PluginMethod public void stop(PluginCall call) {
        main.post(() -> {
            if (!bound) call.resolve();
            else forward("stop", call);
        });
    }

    @PluginMethod public void release(PluginCall call) {
        main.post(() -> {
            releaseService("File transfer was closed");
            call.resolve();
        });
    }

    @PluginMethod public void peers(PluginCall call) { forward("peers", call); }
    @PluginMethod public void answer(PluginCall call) { forward("answer", call); }
    @PluginMethod public void send(PluginCall call) { forward("send", call); }
    @PluginMethod public void qrStart(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> qrStart(call))) return;
        forward("qrStart", call);
    }
    @PluginMethod public void qrClose(PluginCall call) {
        main.post(() -> {
            if (!bound) call.resolve();
            else forward("qrClose", call);
        });
    }
    @PluginMethod public void history(PluginCall call) { forward("history", call); }
    @PluginMethod public void delete(PluginCall call) { forward("delete", call); }
    @PluginMethod public void document(PluginCall call) { forward("document", call); }
    @PluginMethod public void playback(PluginCall call) {
        request("playback", call, call.getData(), result -> {
            try {
                String key = result.getString("key");
                MediaPlugin.persistPlaylist(getContext(), key, new JSArray(result.getJSONArray("entries").toString()));
                call.resolve(new JSObject().put("key", key));
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    @PluginMethod public void pick(PluginCall call) {
        main.post(() -> {
            if (picking) { call.reject("File picker already open"); return; }
            try {
                picking = true;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(call, intent, "picked");
            } catch (Exception error) {
                picking = false;
                call.reject(error.getMessage(), error);
            }
        });
    }

    @ActivityCallback private void picked(PluginCall call, ActivityResult result) {
        picking = false;
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        JSArray sources = new JSArray();
        ClipData clip = data.getClipData();
        if (clip != null) {
            if (clip.getItemCount() > QuickTransferStore.MAX_FILES) {
                call.reject("Too many files");
                return;
            }
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri source = clip.getItemAt(i).getUri();
                if (source != null) sources.put(source.toString());
            }
        } else if (data.getData() != null) {
            sources.put(data.getData().toString());
        }
        request("pick", call, new JSObject().put("sources", sources), call::resolve);
    }

    @PluginMethod public void save(PluginCall call) {
        request("saveInfo", call, call.getData(), result -> {
            if (saving) { call.reject("Save dialog already open"); return; }
            try {
                saving = true;
                Intent intent = result.optInt("count", 1) > 1
                    ? new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    : new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(result.optString("type")).putExtra(Intent.EXTRA_TITLE, result.optString("name"));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                startActivityForResult(call, intent, "saved");
            } catch (Exception error) {
                saving = false;
                call.reject(error.getMessage(), error);
            }
        });
    }

    @ActivityCallback private void saved(PluginCall call, ActivityResult result) {
        saving = false;
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        request("save", call, call.getData().put("destination", data.getData().toString()), call::resolve);
    }

    @PluginMethod public void share(PluginCall call) {
        request("share", call, call.getData(), result -> {
            try {
                org.json.JSONArray values = result.getJSONArray("uris");
                ArrayList<Uri> uris = new ArrayList<>();
                for (int i = 0; i < values.length(); i++) uris.add(Uri.parse(values.getString(i)));
                Intent intent = uris.size() == 1
                    ? new Intent(Intent.ACTION_SEND).setType(result.optString("type"))
                        .putExtra(Intent.EXTRA_STREAM, uris.get(0))
                    : new Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*")
                        .putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                ClipData clip = ClipData.newUri(getContext().getContentResolver(), result.optString("name"), uris.get(0));
                for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
                intent.setClipData(clip);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(Intent.createChooser(intent, null));
                call.resolve();
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> releaseService("File transfer was closed"));
    }
}
