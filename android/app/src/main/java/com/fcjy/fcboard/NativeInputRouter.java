package com.fcjy.fcboard;

import android.graphics.RectF;
import android.view.MotionEvent;
import java.util.*;

/** One physical touchscreen may span several native canvases. Ownership belongs
 * to each pointer, while device/source/downTime and every historical sample stay intact. */
final class NativeInputRouter {
    interface Exclusion { boolean contains(MotionEvent event, int pointer); }
    private final Map<NativeInkView,RectF> surfaces;
    private final Exclusion controls;
    private final Map<NativeInputStream,Map<Integer,NativeInkView>> captured=new HashMap<>();
    private final Set<NativeInputStream> boardGestures = new HashSet<>();
    private static final class Provisional {
        final int pointer;
        float x,y,travel;
        Provisional(MotionEvent event,int index){
            pointer=event.getPointerId(index);x=event.getX(index);y=event.getY(index);
        }
        void move(float nextX,float nextY){travel+=(float)Math.hypot(nextX-x,nextY-y);x=nextX;y=nextY;}
    }
    private final Map<NativeInputStream,Provisional> provisional = new HashMap<>();
    NativeInputRouter(Map<NativeInkView,RectF> surfaces){this(surfaces, (event,pointer)->false);}
    NativeInputRouter(Map<NativeInkView,RectF> surfaces, Exclusion controls){
        this.surfaces=surfaces;
        this.controls=controls;
    }
    void clear(){captured.clear();boardGestures.clear();provisional.clear();}
    void cancelDevice(int id){
        boardGestures.removeIf(stream -> stream.device == id);
        provisional.keySet().removeIf(stream -> stream.device == id);
        Iterator<Map.Entry<NativeInputStream,Map<Integer,NativeInkView>>> entries=captured.entrySet().iterator();
        while(entries.hasNext()){
            Map.Entry<NativeInputStream,Map<Integer,NativeInkView>> entry=entries.next();
            if(entry.getKey().device!=id)continue;
            for(NativeInkView view:new HashSet<>(entry.getValue().values()))view.submitCancel(entry.getKey());
            entries.remove();
        }
    }
    void remove(NativeInkView view){for(Map<Integer,NativeInkView> pointers:captured.values())pointers.values().removeIf(owner->owner==view);}
    boolean dispatch(MotionEvent event){return dispatch(event,remaining->{});}
    boolean dispatch(MotionEvent event,java.util.function.Consumer<MotionEvent> forward){
        NativeInputStream stream=new NativeInputStream(event);
        int action=event.getActionMasked(),changed=event.getActionIndex();
        boolean onControl = (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN)
            && controls.contains(event, changed);
        if (boardGestures.contains(stream)) {
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) boardGestures.remove(stream);
            return false;
        }
        Map<Integer,NativeInkView> pointers=captured.get(stream);
        Provisional firstFinger=provisional.get(stream);
        if(firstFinger!=null){
            int index=event.findPointerIndex(firstFinger.pointer);
            if(index>=0){
                for(int i=0;i<event.getHistorySize();i++)firstFinger.move(event.getHistoricalX(index,i),event.getHistoricalY(index,i));
                firstFinger.move(event.getX(index),event.getY(index));
            }
        }
        if (action == MotionEvent.ACTION_POINTER_DOWN && !onControl && pointers != null && event.getPointerCount() == 2) {
            int first = 1 - changed;
            NativeInkView owner = pointers.get(event.getPointerId(first));
            RectF box = surfaces.get(owner);
            if (box != null && box.contains(event.getX(changed), event.getY(changed))
                    && firstFinger!=null && firstFinger.pointer==event.getPointerId(first)
                    && owner.accepts(event,changed,box.left,box.top)
                    && owner.provisionalFinger(event,changed,firstFinger.travel)) {
                // WebView never saw the provisional finger. Give the existing
                // board pan/zoom handler a DOWN, then the true second DOWN and
                // all subsequent two- or multi-contact events in their order.
                owner.submitCancel(stream);
                captured.remove(stream);
                provisional.remove(stream);
                boardGestures.add(stream);
                MotionEvent down = subset(event,Collections.singletonList(first));
                down.setAction(MotionEvent.ACTION_DOWN);
                try { forward.accept(down); } finally { down.recycle(); }
                return false;
            }
        }
        if(action==MotionEvent.ACTION_DOWN&&pointers!=null){for(NativeInkView view:new HashSet<>(pointers.values()))view.submitCancel(stream);captured.remove(stream);provisional.remove(stream);pointers=null;}
        if(!onControl&&(action==MotionEvent.ACTION_DOWN||action==MotionEvent.ACTION_POINTER_DOWN)){
            if(pointers==null)pointers=new HashMap<>();
            for(Map.Entry<NativeInkView,RectF> entry:surfaces.entrySet()){
                RectF box=entry.getValue();
                if(box.contains(event.getX(changed),event.getY(changed))&&entry.getKey().accepts(event,changed,box.left,box.top)){
                    NativeInkView view=entry.getKey();
                    pointers.put(event.getPointerId(changed),view);captured.put(stream,pointers);
                    if(action==MotionEvent.ACTION_DOWN&&view.provisionalFinger(event,changed,0))
                        provisional.put(stream,new Provisional(event,changed));
                    break;
                }
            }
        }
        if(pointers==null||pointers.isEmpty())return false;
        // The common MOVE stays on one canvas. Keep its history intact without
        // allocating pointer groups at the sampling rate of the infrared panel.
        if (action == MotionEvent.ACTION_MOVE) {
            NativeInkView owner = pointers.get(event.getPointerId(0));
            RectF bounds = surfaces.get(owner);
            if (bounds != null) {
                int index = 1;
                while (index < event.getPointerCount() && pointers.get(event.getPointerId(index)) == owner) index++;
                if (index == event.getPointerCount()) {
                    owner.submitTouch(event, bounds.left, bounds.top);
                    return true;
                }
            }
        }
        Map<NativeInkView,List<Integer>> groups=new LinkedHashMap<>();
        for(int i=0;i<event.getPointerCount();i++){
            NativeInkView view=pointers.get(event.getPointerId(i));
            if(view!=null&&surfaces.containsKey(view))groups.computeIfAbsent(view,key->new ArrayList<>()).add(i);
        }
        List<Integer> unowned=new ArrayList<>();
        for(int i=0;i<event.getPointerCount();i++)if(!pointers.containsKey(event.getPointerId(i)))unowned.add(i);
        for(Map.Entry<NativeInkView,List<Integer>> group:groups.entrySet()){
            NativeInkView view=group.getKey();RectF bounds=surfaces.get(view);
            if(group.getValue().size()==event.getPointerCount())view.submitTouch(event,bounds.left,bounds.top);
            else{
                MotionEvent subset=subset(event,group.getValue());
                try{view.submitTouch(subset,bounds.left,bounds.top);}finally{subset.recycle();}
            }
        }
        // A toolbar/WebView pointer can share this exact MotionEvent with native
        // ink. Forward its real filtered lifecycle, including UP/CANCEL; consuming
        // the whole packet otherwise leaves the editor permanently cursor-down.
        if(!groups.isEmpty()&&!unowned.isEmpty()){
            MotionEvent remainder=subset(event,unowned);
            try{forward.accept(remainder);}finally{remainder.recycle();}
        }
        if(action==MotionEvent.ACTION_UP||action==MotionEvent.ACTION_CANCEL){captured.remove(stream);provisional.remove(stream);}
        else if(action==MotionEvent.ACTION_POINTER_UP){
            int pointer=event.getPointerId(changed);
            pointers.remove(pointer);
            if(firstFinger!=null&&firstFinger.pointer==pointer)provisional.remove(stream);
        }
        return !groups.isEmpty();
    }
    // MotionEvent.split is not part of the public SDK. Recreate only filtered
    // multi-surface events with public obtain/addBatch APIs, preserving history.
    static MotionEvent subset(MotionEvent event,List<Integer> indices){
        int count=indices.size(),action=event.getActionMasked(),local=indices.indexOf(event.getActionIndex());
        if(action==MotionEvent.ACTION_POINTER_DOWN||action==MotionEvent.ACTION_POINTER_UP){
            action=local<0?MotionEvent.ACTION_MOVE:count==1?(action==MotionEvent.ACTION_POINTER_DOWN?MotionEvent.ACTION_DOWN:MotionEvent.ACTION_UP):action|(local<<MotionEvent.ACTION_POINTER_INDEX_SHIFT);
        }
        MotionEvent.PointerProperties[] properties=new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coordinates=new MotionEvent.PointerCoords[count];
        for(int i=0;i<count;i++){properties[i]=new MotionEvent.PointerProperties();event.getPointerProperties(indices.get(i),properties[i]);coordinates[i]=new MotionEvent.PointerCoords();}
        int history=event.getHistorySize();
        fill(event,indices,coordinates,history>0?0:-1);
        MotionEvent result=MotionEvent.obtain(event.getDownTime(),history>0?event.getHistoricalEventTime(0):event.getEventTime(),action,count,properties,coordinates,event.getMetaState(),event.getButtonState(),event.getXPrecision(),event.getYPrecision(),event.getDeviceId(),event.getEdgeFlags(),event.getSource(),event.getFlags());
        for(int sample=1;sample<=history;sample++){
            fill(event,indices,coordinates,sample==history?-1:sample);
            result.addBatch(sample==history?event.getEventTime():event.getHistoricalEventTime(sample),coordinates,event.getMetaState());
        }
        return result;
    }
    private static void fill(MotionEvent event,List<Integer> indices,MotionEvent.PointerCoords[] coordinates,int history){
        for(int i=0;i<indices.size();i++)if(history<0)event.getPointerCoords(indices.get(i),coordinates[i]);else event.getHistoricalPointerCoords(indices.get(i),history,coordinates[i]);
    }
}
