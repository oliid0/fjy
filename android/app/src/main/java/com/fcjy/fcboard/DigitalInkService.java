package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;

/** The same private compute process also hosts offline speech and translation. */
public final class DigitalInkService extends Service {
    static final int RECOGNIZE=1, PREPARE=2, LIST=3, DOWNLOAD=4, DELETE=5, CANCEL=6, PACKS_CHANGED=7, BOARD_LOAD=8;
    private DigitalInkEngine engine;
    private volatile Messenger listener;
    private final Messenger commands=new Messenger(new Handler(Looper.getMainLooper(),this::dispatch));

    @Override public void onCreate(){
        super.onCreate();
        engine=new DigitalInkEngine(getApplicationContext(),new BoardPerformance.Monitor(this),
            state->send(listener,PACKS_CHANGED,new Bundle(),state),
            ()->FcboardApplication.initializeComputeMlKit(this));
    }
    @Override public IBinder onBind(Intent intent){return commands.getBinder();}

    private boolean dispatch(Message message){
        Bundle args=message.getData();
        String id=args.getString("id","");
        if(args.containsKey("boardBusyUntil"))engine.boardLoad(args.getLong("boardBusyUntil"));
        if(message.what==BOARD_LOAD)return true;
        if(message.what==CANCEL){engine.cancel(id);return true;}
        Messenger reply=message.replyTo;
        if(reply==null)return true;
        listener=reply;
        AtomicReference<ParcelFileDescriptor> input=new AtomicReference<>(args.getParcelable("strokes"));
        DigitalInkEngine.Call call=new DigitalInkEngine.Call(id,args.getString("language","zh-Hani-CN")){
            @Override boolean selectionSearch(){return args.getBoolean("selectionSearch");}
            @Override JSObject read() throws Exception {
                String inline=args.getString("payload");
                if(inline!=null)return new JSObject(inline);
                ParcelFileDescriptor file=input.getAndSet(null);
                if(file==null)throw new IllegalArgumentException("Missing handwriting samples");
                try(InputStream stream=new ParcelFileDescriptor.AutoCloseInputStream(file)){
                    ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                    byte[] buffer=new byte[16384];
                    for(int count;(count=stream.read(buffer))!=-1;){
                        if(bytes.size()+count>8*1024*1024)throw new IllegalArgumentException("Handwriting selection is too large");
                        bytes.write(buffer,0,count);
                    }
                    return new JSObject(new String(bytes.toByteArray(),StandardCharsets.UTF_8));
                }
            }
            @Override void resolve(JSObject value){respond(value,null,null);}
            @Override void reject(String reason,String code,JSObject data){respond(data,reason,code);}
            private void respond(JSObject data,String reason,String code){
                ParcelFileDescriptor file=input.getAndSet(null);
                if(file!=null)try{file.close();}catch(java.io.IOException ignored){}
                Bundle result=new Bundle();
                result.putString("id",id);
                result.putString("error",reason);
                result.putString("code",code);
                send(reply,0,result,data);
            }
        };
        switch(message.what){
            case RECOGNIZE: engine.recognize(call); break;
            case PREPARE: engine.prepare(call); break;
            case LIST: engine.listPacks(call); break;
            case DOWNLOAD:
            case DELETE: engine.changePack(call,args.getString("tag",""),message.what==DELETE); break;
            default: call.reject("Unknown handwriting operation","HANDWRITING_INFERENCE_FAILED",null);
        }
        return true;
    }

    private static void send(Messenger target,int kind,Bundle result,JSObject json){
        if(target==null)return;
        if(json!=null)result.putString("json",json.toString());
        Message message=Message.obtain(null,kind);
        message.setData(result);
        try{target.send(message);}catch(RemoteException ignored){}
    }
    @Override public void onDestroy(){listener=null;engine.close();super.onDestroy();}
}
