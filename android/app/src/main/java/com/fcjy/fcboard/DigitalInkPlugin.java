package com.fcjy.fcboard;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** Offline handwriting models and their catalog are loaded only in :ai_compute. */
@CapacitorPlugin(name = "FcboardDigitalInk")
public final class DigitalInkPlugin extends Plugin {
    private final ScheduledExecutorService ipc=Executors.newSingleThreadScheduledExecutor(
        task->new Thread(task,"fcboard-handwriting-ipc"));
    private final Map<String,Pending> pending=new LinkedHashMap<>();
    private WorkerBinding binding;
    private Messenger remote;
    private ScheduledFuture<?> idle, health;
    private BoardPerformance.Monitor performance;
    private volatile boolean closed;
    private static final class Pending {
        final PluginCall call;
        final String language;
        final int operation;
        final ScheduledFuture<?> timeout;
        Pending(PluginCall call,String language,int operation,ScheduledFuture<?> timeout){
            this.call=call;this.language=language;this.operation=operation;this.timeout=timeout;
        }
    }
    private final Messenger replies=new Messenger(new Handler(Looper.getMainLooper(),message->{
        int kind=message.what;
        Bundle data=message.getData();
        if(!closed)ipc.execute(()->complete(kind,data));
        return true;
    }));

    private Messenger connect() throws Exception {
        if(remote!=null)return remote;
        WorkerBinding next=new WorkerBinding(getContext(),DigitalInkService.class);
        binding=next;
        android.os.IBinder binder=next.await();
        binder.linkToDeath(()->{
            if(!closed)ipc.execute(()->{if(binding==next)lost();});
        },0);
        remote=new Messenger(binder);
        health=ipc.scheduleWithFixedDelay(this::reportLoad,1,1,TimeUnit.SECONDS);
        return remote;
    }
    private BoardPerformance.Monitor performance(){
        if(performance==null)performance=new BoardPerformance.Monitor(getContext());
        return performance;
    }
    private boolean inputBehind(){
        return android.os.SystemClock.uptimeMillis()<BoardPerformance.inputBusyUntil();
    }
    private void reportLoad(){
        if(closed||remote==null)return;
        if(performance().resourcesLimited()&&pending.isEmpty()){
            disconnect();
            return;
        }
        Message load=Message.obtain(null,DigitalInkService.BOARD_LOAD);
        load.getData().putLong("boardBusyUntil",BoardPerformance.inputBusyUntil());
        try{remote.send(load);}catch(RemoteException disconnected){lost();}
    }
    private void complete(int kind,Bundle data){
        Pending request=kind==DigitalInkService.PACKS_CHANGED?null:pending.remove(data.getString("id",""));
        if(request==null&&kind!=DigitalInkService.PACKS_CHANGED)return;
        try{
            String raw=data.getString("json");
            JSObject result=raw==null?null:new JSObject(raw);
            if(kind==DigitalInkService.PACKS_CHANGED){if(result!=null)notifyListeners("packsChanged",result);}
            else{
                request.timeout.cancel(false);
                String error=data.getString("error");
                if(error!=null)request.call.reject(error,data.getString("code"),null,result);
                else request.call.resolve(result);
            }
        }catch(org.json.JSONException invalid){
            if(request!=null)request.call.reject("Invalid handwriting response",invalid);
        }finally{scheduleIdle();}
    }
    private void scheduleIdle(){
        if(idle!=null)idle.cancel(false);
        if(remote!=null&&pending.isEmpty()&&!closed)idle=ipc.schedule(this::disconnect,
            performance().resourcesLimited()?0:performance().tier.handwritingIdleMs,TimeUnit.MILLISECONDS);
    }
    private void disconnect(){
        if(health!=null)health.cancel(false);
        if(idle!=null)idle.cancel(false);
        if(binding!=null)binding.close();
        binding=null;
        remote=null;
    }
    private void lost(){
        disconnect();
        for(Pending request:pending.values()){
            request.timeout.cancel(false);
            request.call.reject("Offline handwriting process stopped","HANDWRITING_INFERENCE_FAILED");
        }
        pending.clear();
    }
    private void submit(PluginCall call,int kind){
        if(closed){call.reject("Offline handwriting recognition closed");return;}
        ipc.execute(()->{
            if(closed){call.reject("Offline handwriting recognition closed");return;}
            String id=call.getString("id",UUID.randomUUID().toString());
            String language=call.getString("language","zh-Hani-CN");
            boolean selectionSearch=call.getBoolean("selectionSearch",false);
            boolean pen=kind==DigitalInkService.RECOGNIZE&&!selectionSearch;
            if(kind==DigitalInkService.PREPARE&&(inputBehind()||performance().resourcesLimited())){
                call.resolve(new JSObject().put("prepared",false));return;
            }
            if(kind==DigitalInkService.PREPARE&&pending.values().stream().anyMatch(
                    value->value.language.equals(language)&&(value.operation==DigitalInkService.PREPARE||value.operation==DigitalInkService.RECOGNIZE))){
                call.resolve(new JSObject().put("prepared",false));return;
            }
            if(pending.size()>=(pen?16:15)||pending.containsKey(id)){
                call.reject("Offline handwriting queue is full","HANDWRITING_INFERENCE_FAILED");return;
            }
            if(idle!=null)idle.cancel(false);
            try{
                Messenger destination=connect();
                Message message=Message.obtain(null,kind);
                Bundle args=new Bundle();
                args.putString("id",id);
                args.putString("language",language);
                args.putString("tag",call.getString("tag",""));
                args.putBoolean("selectionSearch",selectionSearch);
                args.putLong("boardBusyUntil",BoardPerformance.inputBusyUntil());
                message.setData(args);
                message.replyTo=replies;
                if(kind==DigitalInkService.RECOGNIZE)sendStrokes(destination,message,call.getString("payload",""));
                else destination.send(message);
                long seconds=kind==DigitalInkService.DOWNLOAD?660:135;
                ScheduledFuture<?> timeout=ipc.schedule(()->cancel(id,"Offline handwriting timed out","HANDWRITING_INFERENCE_FAILED"),seconds,TimeUnit.SECONDS);
                pending.put(id,new Pending(call,language,kind,timeout));
            }catch(Exception error){
                call.reject("Offline handwriting could not start","HANDWRITING_INFERENCE_FAILED",error);
                if(remote==null||error instanceof RemoteException)lost();
                scheduleIdle();
            }
        });
    }
    private void sendStrokes(Messenger target,Message message,String payload) throws Exception {
        // Short queries fit comfortably in a Binder transaction; only dense
        // selections need a file descriptor.
        if(!payload.isEmpty()&&payload.length()<=32768){
            message.getData().putString("payload",payload);
            target.send(message);
            return;
        }
        byte[] bytes=payload.getBytes(StandardCharsets.UTF_8);
        if(bytes.length==0||bytes.length>8*1024*1024)throw new IllegalArgumentException("Invalid handwriting payload");
        File spool=File.createTempFile("handwriting-",null,getContext().getCacheDir());
        try{
            try(FileOutputStream output=new FileOutputStream(spool)){output.write(bytes);}
            try(ParcelFileDescriptor reader=ParcelFileDescriptor.open(spool,ParcelFileDescriptor.MODE_READ_ONLY)){
                message.getData().putParcelable("strokes",reader);
                target.send(message);
            }
        }finally{spool.delete();}
    }
    private void cancel(String id,String reason,String code){
        Pending request=pending.remove(id);
        if(request==null)return;
        request.timeout.cancel(false);
        if(remote!=null){
            Message message=Message.obtain(null,DigitalInkService.CANCEL);
            message.getData().putString("id",id);
            try{remote.send(message);}catch(RemoteException disconnected){lost();}
        }
        request.call.reject(reason,code);
        scheduleIdle();
    }

    @PluginMethod public void status(PluginCall call){
        if(closed){call.reject("Offline handwriting recognition closed");return;}
        ipc.execute(()->{
            BoardPerformance.Monitor budget=performance();
            call.resolve(new JSObject().put("fast",budget.tier==BoardPerformance.Tier.FAST)
                .put("busy",inputBehind()||budget.resourcesLimited()));
        });
    }
    @PluginMethod public void recognize(PluginCall call){submit(call,DigitalInkService.RECOGNIZE);}
    @PluginMethod public void prepare(PluginCall call){submit(call,DigitalInkService.PREPARE);}
    @PluginMethod public void listPacks(PluginCall call){submit(call,DigitalInkService.LIST);}
    @PluginMethod public void downloadPack(PluginCall call){submit(call,DigitalInkService.DOWNLOAD);}
    @PluginMethod public void deletePack(PluginCall call){submit(call,DigitalInkService.DELETE);}
    @PluginMethod public void cancel(PluginCall call){
        if(closed){call.resolve();return;}
        ipc.execute(()->{cancel(call.getString("id",""),"Handwriting changed","HANDWRITING_INFERENCE_CANCELLED");call.resolve();});
    }
    @Override protected void handleOnDestroy(){
        closed=true;
        ipc.execute(()->{
            if(idle!=null)idle.cancel(false);
            for(String id:pending.keySet().toArray(new String[0]))cancel(id,"Offline handwriting recognition closed","HANDWRITING_INFERENCE_CANCELLED");
            disconnect();
        });
        ipc.shutdown();
    }
}
