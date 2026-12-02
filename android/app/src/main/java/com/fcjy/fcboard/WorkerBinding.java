package com.fcjy.fcboard;

import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.net.Uri;
import android.os.IBinder;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** Owned by a background task. A unique binding can own remote, mutable model state. */
final class WorkerBinding implements ServiceConnection, AutoCloseable {
    private final Context context;
    private final CompletableFuture<IBinder> ready = new CompletableFuture<>();
    private boolean bound;
    WorkerBinding(Context context, Class<? extends Service> service) {
        this.context = context.getApplicationContext();
        Intent intent = new Intent(context, service).setData(Uri.fromParts("fcboard", UUID.randomUUID().toString(), null));
        bound = this.context.bindService(intent, this, Context.BIND_AUTO_CREATE);
        if (!bound) throw new IllegalStateException("Unable to bind " + service.getSimpleName());
    }
    IBinder await() throws Exception { return ready.get(15, TimeUnit.SECONDS); }
    public void onServiceConnected(ComponentName name, IBinder binder) { ready.complete(binder); }
    public void onServiceDisconnected(ComponentName name) { ready.completeExceptionally(new IllegalStateException("Process stopped")); }
    public void onBindingDied(ComponentName name) { onServiceDisconnected(name); }
    public void onNullBinding(ComponentName name) { onServiceDisconnected(name); }
    public synchronized void close() { if (bound) { bound = false; context.unbindService(this); } }
}
