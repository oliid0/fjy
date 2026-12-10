package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import com.getcapacitor.JSObject;

/** The board's offline handwriting service keeps its recognizers in the main process. */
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
        DigitalInkEngine.Call call=new DigitalInkEngine.Call(id,args.getString("language","zh-Hani-CN")){
            @Override JSObject read() throws Exception {
                return new JSObject(args.getString("payload"));
            }
            @Override void resolve(JSObject value){respond(value,null,null);}
            @Override void reject(String reason,String code,JSObject data){respond(data,reason,code);}
            private void respond(JSObject data,String reason,String code){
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
