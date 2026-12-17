package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.InputDevice;
import android.widget.FrameLayout;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Real Android Views/MotionEvent/Canvas; no WebView or mocked renderer. */
@RunWith(AndroidJUnit4.class)
public class NativeInputTest {
    @Test public void diagonalLassoCoversTheSweptFillButSkipsOppositeCorners() {
        List<android.graphics.RectF> dirty = new ArrayList<>();
        NativeInkView.invalidateLasso(3500, 200, 300, 1900, 330, 1870, 4,
            new android.graphics.RectF(), area -> dirty.add(new android.graphics.RectF(area)));
        for (int step = 0; step <= 100; step++) {
            float t = step / 100f;
            for (int offset = 0; offset <= 30; offset++) {
                float x = 3500 + t * (300 + offset - 3500);
                float y = 200 + t * (1900 - offset - 200);
                assertTrue(dirty.stream().anyMatch(area -> area.contains(x, y)));
            }
        }
        assertFalse(dirty.stream().anyMatch(area -> area.contains(300, 200) || area.contains(3500, 1900)));
    }

    @Test public void sideboardLockChangesNativeStatusWithoutInterceptingTouch() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            android.content.Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
            PanelTouchLockView label = new PanelTouchLockView(context);
            assertEquals(android.view.View.GONE, label.getVisibility());
            label.setLocked(true);
            assertEquals(android.view.View.VISIBLE, label.getVisibility());
            assertFalse(label.isClickable());
            assertFalse(label.isFocusable());
            assertNull(label.getContentDescription());
            assertEquals(android.view.View.ACCESSIBILITY_LIVE_REGION_NONE, label.getAccessibilityLiveRegion());
            label.setLocked(false);
            assertEquals(android.view.View.GONE, label.getVisibility());
        });
    }

    @Test public void reconfiguringTheHardPenPreservesItsWidthAtPanelDensity() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (float scale : new float[]{1, 1.5f, 2, 3}) {
                NativeInkView firstView = surface(new ArrayList<>(), "pen");
                NativeInkView editor = surface(new ArrayList<>(), "pen");
                for (NativeInkView view : new NativeInkView[]{firstView, editor, editor}) {
                    view.configure("editor", true, 0, 0, scale, 4 / scale, 1 / scale, 1, "#1e1e1e",
                        false, 80 / scale, Collections.emptyList(), null, 0, "pen", true, 150 / scale,
                        new JSObject().put("pen", "hard").put("nib", true).put("variation", 35));
                }
                Bitmap first = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
                Bitmap normal = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
                try {
                    for (NativeInkView view : new NativeInkView[]{firstView, editor}) {
                        motion(view, MotionEvent.ACTION_DOWN, 11, 1, 2, 20, 60);
                        motion(view, MotionEvent.ACTION_MOVE, 11, 1, 2, 120, 60);
                        motion(view, MotionEvent.ACTION_UP, 11, 1, 2, 120, 140);
                    }
                    firstView.paintCanvas(new Canvas(first));
                    editor.paintCanvas(new Canvas(normal));
                    assertTrue(Color.alpha(normal.getPixel(60, 60)) > 0);
                    assertTrue("Opening stroke at density " + scale, first.sameAs(normal));
                } finally {
                    first.recycle();
                    normal.recycle();
                }
            }
        });
    }

    @Test public void handbackUsesTheConfiguredFootprintInEveryToolMode() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            for(String mode:new String[]{"pen","erase","regionErase"}){
                List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,mode);
                for(int size:new int[]{24,144}){
                    view.configure(mode,true,0,0,1,4,1,1,"#ff0000",false,36,
                        Collections.emptyList(),null,0,mode,true,size,null);
                    motion(view,MotionEvent.ACTION_DOWN,11,1,100,110,60,80);
                    motion(view,MotionEvent.ACTION_MOVE,11,1,100,110,90,80);
                    motion(view,MotionEvent.ACTION_UP,11,1,100,110,90,80);
                    assertEquals("start",events.get(0).optString("phase"));
                    assertEquals("end",events.get(events.size()-1).optString("phase"));
                    for(JSObject event:events){
                        assertEquals("erase",event.optString("mode"));
                        assertTrue(event.optBoolean("palm"));
                        assertEquals(size,event.optDouble("width"),.001);
                        assertEquals(size*1.2,event.optDouble("height"),.001);
                    }
                    events.clear();
                }
            }
        });
    }
    @Test public void fiveLongNarrowFingersAndOneBroadSpikeRemainIndependentPens() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,"pen");
            for(int count=1;count<=5;count++)motion(view,count==1?MotionEvent.ACTION_DOWN:MotionEvent.ACTION_POINTER_DOWN|((count-1)<<8),11,count,70,8,20,20);
            motion(view,MotionEvent.ACTION_MOVE,11,5,70,70,50,50);
            motion(view,MotionEvent.ACTION_MOVE,11,5,70,8,80,80);
            for(int count=5;count>=1;count--)motion(view,count==1?MotionEvent.ACTION_UP:MotionEvent.ACTION_POINTER_UP|((count-1)<<8),11,count,70,8,100,100);
            assertEquals(10,events.size());
            for(JSObject event:events){assertEquals("pen",event.optString("mode"));assertNotEquals("cancel",event.optString("phase"));}
        });
    }
    @Test public void penKeepsEntireStrokeWhenItLeavesAndReentersAnObject() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>();
            NativeInkView view = surface(events, "pen");
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 2, 2, 20, 20);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 2, 2, 60, 30);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 2, 2, 120, 30);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 2, 2, 80, 30);
            motion(view, MotionEvent.ACTION_UP, 11, 1, 2, 2, 80, 30);
            assertEquals(2, events.size());
            JSObject ended = events.get(1);
            assertEquals("end", ended.optString("phase"));
            JSONArray points = ended.optJSONArray("points");
            assertNotNull(points);
            assertEquals(4, points.length());
            assertEquals(120, points.optJSONArray(2).optDouble(0), .001);
            assertEquals(80, points.optJSONArray(3).optDouble(0), .001);
        });
    }

    @Test public void fourFingersKeepTheirOwnPressure() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>();
            NativeInkView view = surface(events, "pen");
            JSObject style = new JSObject().put("pen", "hard").put("pressureEnabled", true);
            view.configure("pen", true, 0, 0, 1, 12, 1, 1, "#ff0000", false, 36,
                Collections.emptyList(), null, 0, "pen", false, 60, style);
            float[] forces = {.2f, .4f, .6f, .8f};
            for (int count = 1; count <= forces.length; count++) {
                int action = count == 1 ? MotionEvent.ACTION_DOWN
                    : MotionEvent.ACTION_POINTER_DOWN | ((count - 1) << 8);
                motion(view, action, 11, count, 2, 2, 20, 20, forces);
            }
            motion(view, MotionEvent.ACTION_MOVE, 11, 4, 2, 2, 120, 20, forces);
            for (int count = forces.length; count > 0; count--) {
                int action = count == 1 ? MotionEvent.ACTION_UP
                    : MotionEvent.ACTION_POINTER_UP | ((count - 1) << 8);
                motion(view, action, 11, count, 2, 2, 120, 20, forces);
                JSObject lift = events.get(events.size() - 1);
                assertTrue(lift.optBoolean("pressureSamples"));
                JSONArray points = lift.optJSONArray("points");
                assertNotNull(points);
                for (int i = 0; i < points.length(); i++) {
                    assertEquals(forces[count - 1], points.optJSONArray(i).optDouble(2), .0001);
                }
            }
        });
    }

    @Test public void sizeOnlyTouchUsesDiameterUntilTheDeviceReportsPressure() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>();
            NativeInkView view = surface(events, "pen");
            JSObject style = new JSObject().put("pen", "hard").put("pressureEnabled", true);
            view.configure("pen", true, 0, 0, 1, 12, 1, 1, "#ff0000", false, 36,
                Collections.emptyList(), null, 0, "pen", false, 60, style);
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 8, 6, 20, 20, new float[]{1});
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 15, 12, 50, 20, new float[]{1});
            motion(view, MotionEvent.ACTION_UP, 11, 1, 15, 12, 90, 20, new float[]{.8f});
            JSObject lift = events.get(events.size() - 1);
            assertTrue(lift.optBoolean("pressureSamples"));
            JSONArray points = lift.optJSONArray("points");
            assertEquals(1.0 / 3, points.optJSONArray(0).optDouble(2), .0001);
            assertEquals(.5, points.optJSONArray(1).optDouble(2), .0001);
            assertEquals(.8, points.optJSONArray(2).optDouble(2), .0001);
        });
    }

    @Test public void turnsReachTheRealContactAndSurviveLiftWithoutInventedSamples() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (boolean pressure : new boolean[]{false, true}) {
                List<JSObject> events = new ArrayList<>();
                NativeInkView view = surface(events, "pen");
                JSObject style = new JSObject();
                style.put("pen","hard");
                style.put("pressureEnabled",pressure);
                view.configure("pen",true,0,0,1,4,1,1,"#ff0000",false,36,
                    Collections.emptyList(),null,0,"pen",false,60,style);
                motion(view,MotionEvent.ACTION_DOWN,11,1,2,10,20);
                motion(view,MotionEvent.ACTION_MOVE,11,1,2,120,20);
                motion(view,MotionEvent.ACTION_MOVE,11,1,2,120,130);
                motion(view,MotionEvent.ACTION_MOVE,11,1,2,120,60);
                Bitmap pixels = Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
                try {
                    for (int phase = 0; phase < 2; phase++) {
                        if (phase == 1) motion(view,MotionEvent.ACTION_UP,11,1,2,120,60);
                        pixels.eraseColor(Color.TRANSPARENT);
                        view.paintCanvas(new Canvas(pixels));
                        assertTrue(Color.alpha(pixels.getPixel(120,20)) > 0);
                        assertTrue(Color.alpha(pixels.getPixel(120,130)) > 0);
                        assertEquals(0,pixels.getPixel(106,34));
                    }
                    assertEquals(4,events.get(1).optJSONArray("points").length());
                } finally { pixels.recycle(); }
            }
        });
    }

    @Test public void establishedFingerKeepsItsInkAndDiagonalReachesTheLiveTip() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events=new ArrayList<>();
            NativeInkView view=surface(events,"pen");
            motion(view,MotionEvent.ACTION_DOWN,11,1,2,20,20);
            motion(view,MotionEvent.ACTION_MOVE,11,1,2,70,45);
            motion(view,MotionEvent.ACTION_MOVE,11,1,60,110,65);
            motion(view,MotionEvent.ACTION_MOVE,11,1,65,150,85);
            Bitmap bitmap=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
            try {
                view.paintCanvas(new Canvas(bitmap));
                int softEdges = 0;
                for (int x=20; x<=150; x++) {
                    int y=20+(x-20)/2;
                    assertTrue("Gap at " + x, Color.alpha(bitmap.getPixel(x,y))>0);
                    for (int row=y-4;row<=y+4;row++) {
                        int alpha=Color.alpha(bitmap.getPixel(x,row));
                        if (alpha>0 && alpha<255) softEdges++;
                    }
                }
                assertTrue("Diagonal coverage has fractional edge pixels",softEdges>50);
            } finally { bitmap.recycle(); }
            motion(view,MotionEvent.ACTION_UP,11,1,65,150,85);
            assertEquals(2,events.size());
            assertEquals("end",events.get(1).optString("phase"));
            assertEquals("pen",events.get(1).optString("mode"));
            assertEquals(2,events.get(0).optDouble("width"),.001);
            assertEquals(2,events.get(0).optDouble("height"),.001);
        });
    }
    @Test public void fiveContinuousFingersKeepEveryPixelAcrossTilesHistoryAndAnotherFingerLift() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (boolean brush : new boolean[]{false,true}) {
                List<JSObject> events=new ArrayList<>(); NativeInkView view=surface(events,"pen");
                view.layout(0,0,600,200);
                JSObject appearance=new JSObject(); appearance.put("pen",brush?"brush":"hard");
                view.configure("five",true,0,0,1,4,1,1,"#ff0000",false,36,Collections.emptyList(),null,0,"pen",true,60,appearance);
                int[] all={0,1,2,3,4};
                for(int count=1;count<=5;count++) fingers(view,count==1?MotionEvent.ACTION_DOWN:MotionEvent.ACTION_POINTER_DOWN|((count-1)<<8),java.util.Arrays.copyOf(all,count),20,false);
                Bitmap pixels=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
                try {
                    for(int x=60;x<=540;x+=40){
                        fingers(view,MotionEvent.ACTION_MOVE,all,x,true);
                        pixels.eraseColor(Color.TRANSPARENT);view.paintCanvas(new Canvas(pixels));
                        for(int id:all)for(int col=20;col<=x+20;col++)assertTrue("Active finger "+id+" gap at "+col+" brush="+brush,Color.alpha(pixels.getPixel(col,20+id*36))>0);
                    }
                    fingers(view,MotionEvent.ACTION_POINTER_UP|(2<<8),all,560,false);
                    int[] remaining={0,1,3,4};
                    fingers(view,MotionEvent.ACTION_MOVE,remaining,580,false);
                    pixels.eraseColor(Color.TRANSPARENT);view.paintCanvas(new Canvas(pixels));
                    for(int id:remaining)for(int col=20;col<=580;col++)assertTrue("Another finger's UP must preserve finger "+id+" at "+col,Color.alpha(pixels.getPixel(col,20+id*36))>0);
                    for(int count=4;count>=1;count--)fingers(view,count==1?MotionEvent.ACTION_UP:MotionEvent.ACTION_POINTER_UP|((count-1)<<8),java.util.Arrays.copyOf(remaining,count),580,false);
                    assertEquals(10,events.size());
                    for(JSObject event:events){assertEquals("pen",event.optString("mode"));assertNotEquals("cancel",event.optString("phase"));}
                } finally { pixels.recycle(); }
            }
        });
    }
    @Test public void anInitialBroadReportCanReturnToWritingWithoutLosingItsOrigin() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,"pen");
            motion(view,MotionEvent.ACTION_DOWN,11,1,70,20,20);
            motion(view,MotionEvent.ACTION_MOVE,11,1,2,80,80);
            motion(view,MotionEvent.ACTION_UP,11,1,2,120,120);
            assertEquals(2,events.size());assertEquals("pen",events.get(0).optString("mode"));
            assertEquals(20,events.get(1).optJSONArray("points").optJSONArray(0).optDouble(0),.001);
            assertEquals(120,events.get(1).optJSONArray("points").optJSONArray(events.get(1).optJSONArray("points").length()-1).optDouble(0),.001);
        });
    }
    @Test public void palmClearsAnUnliftedPenAndLaterWritingCanCrossTheOldErasedArea() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,"pen");
            motion(view,MotionEvent.ACTION_DOWN,22,1,2,20,60);
            motion(view,MotionEvent.ACTION_MOVE,22,1,2,180,60);
            motion(view,MotionEvent.ACTION_DOWN,11,1,70,70,60);
            motion(view,MotionEvent.ACTION_MOVE,11,1,70,130,60);
            motion(view,MotionEvent.ACTION_UP,11,1,70,130,60);
            Bitmap pixels=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
            try {
                view.paintCanvas(new Canvas(pixels));assertEquals("Already produced ink is erased before the finger lifts",0,Color.alpha(pixels.getPixel(100,60)));
                motion(view,MotionEvent.ACTION_MOVE,22,1,2,100,60);
                pixels.eraseColor(Color.TRANSPARENT);view.paintCanvas(new Canvas(pixels));assertTrue("New ink may cross the old erase",Color.alpha(pixels.getPixel(100,60))>0);
                motion(view,MotionEvent.ACTION_UP,22,1,2,80,60);
                JSObject end=events.get(events.size()-1);assertEquals("pen",end.optString("mode"));
                assertTrue(end.optJSONArray("cuts").length()>0);assertEquals(1,end.optJSONArray("cuts").optJSONObject(0).optInt("at"));
            }finally{pixels.recycle();}
        });
    }
    @Test public void cancellingAPalmRestoresOnlyItsCutsOnAnActiveWriter() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,"pen");
            motion(view,MotionEvent.ACTION_DOWN,22,1,2,20,60);motion(view,MotionEvent.ACTION_MOVE,22,1,2,180,60);
            motion(view,MotionEvent.ACTION_DOWN,11,1,70,70,60);motion(view,MotionEvent.ACTION_MOVE,11,1,70,130,60);
            motion(view,MotionEvent.ACTION_CANCEL,11,1,70,130,60);
            Bitmap pixels=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
            try{view.paintCanvas(new Canvas(pixels));assertTrue(Color.alpha(pixels.getPixel(100,60))>0);}finally{pixels.recycle();}
            motion(view,MotionEvent.ACTION_UP,22,1,2,180,60);
            assertEquals(0,events.get(events.size()-1).optJSONArray("cuts").length());
        });
    }
    @Test public void supportsTwentyContactsWithoutDroppingPendingStrokes() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            for (int count=1; count<=20; count++) motion(view, count==1 ? MotionEvent.ACTION_DOWN : MotionEvent.ACTION_POINTER_DOWN | ((count-1)<<8), 11, count, 2, 20, 20);
            assertEquals(20, events.size());
            for (int count=20; count>=1; count--) motion(view, count==1 ? MotionEvent.ACTION_UP : MotionEvent.ACTION_POINTER_UP | ((count-1)<<8), 11, count, 2, 20, 20);
            assertEquals(40, events.size());
            java.util.Set<String> completed = new java.util.HashSet<>();
            for (JSObject event:events) if (event.optString("phase").equals("end")) completed.add(event.optString("id"));
            assertEquals("All twenty strokes survive delayed WebView acknowledgements", 20, completed.size());
        });
    }
    @Test public void twoHundredIndependentContactsKeepTheirOwnPendingInkUntilAcknowledged() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            List<JSObject> events=new ArrayList<>();NativeInkView view=surface(events,"pen");
            for(int i=0;i<200;i++)motion(view,MotionEvent.ACTION_DOWN,1000+i,1,2,20+i%20*6,20+i/20*6);
            assertEquals(200,events.size());
            for(int i=0;i<200;i++)motion(view,MotionEvent.ACTION_MOVE,1000+i,1,2,23+i%20*6,24+i/20*6);
            for(int i=199;i>=0;i--)motion(view,MotionEvent.ACTION_UP,1000+i,1,2,23+i%20*6,24+i/20*6);
            assertEquals(400,events.size());
            java.util.Set<String> completed=new java.util.HashSet<>();
            for(JSObject event:events)if(event.optString("phase").equals("end"))completed.add(event.optString("id"));
            assertEquals(200,completed.size());
            Bitmap pixels=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
            try {
                view.paintCanvas(new Canvas(pixels));assertTrue(Color.alpha(pixels.getPixel(23,24))>0);
                for(String id:completed)view.acknowledge(id);
                pixels.eraseColor(Color.TRANSPARENT);view.paintCanvas(new Canvas(pixels));
                Bitmap empty=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
                try{assertTrue("Every acknowledged contact releases its preview",pixels.sameAs(empty));}finally{empty.recycle();}
            }finally{pixels.recycle();}
        });
    }

    @Test public void aRestingHandDoesNotEraseOrEndTheOtherDevicesPen() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            view.setMultiStroke(false);
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 70, 20, 20);
            assertEquals(0, events.size());
            motion(view, MotionEvent.ACTION_DOWN, 22, 1, 2, 70, 70);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 70, 21, 20);
            motion(view, MotionEvent.ACTION_MOVE, 22, 1, 2, 130, 70);
            motion(view, MotionEvent.ACTION_UP, 22, 1, 2, 150, 70);
            motion(view, MotionEvent.ACTION_UP, 11, 1, 70, 21, 20);
            assertEquals(2, events.size());
            assertEquals("pen", events.get(0).optString("mode"));
            assertEquals("end", events.get(1).optString("phase"));
            assertTrue(events.get(1).optJSONArray("points").length() >= 3);
        });
    }
    @Test public void mainAndExternalDevicePointerZeroRemainIndependent() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 2, 20, 20);
            motion(view, MotionEvent.ACTION_DOWN, 22, 1, 2, 80, 80);
            motion(view, MotionEvent.ACTION_CANCEL, 11, 1, 2, 20, 20);
            motion(view, MotionEvent.ACTION_MOVE, 22, 1, 2, 120, 80);
            motion(view, MotionEvent.ACTION_UP, 22, 1, 2, 150, 80);
            assertEquals(4, events.size());
            assertEquals("cancel", events.get(2).optString("phase"));
            assertEquals(events.get(1).optString("id"), events.get(3).optString("id"));
            assertEquals("end", events.get(3).optString("phase"));
        });
    }
    @Test public void confirmedPalmErasureDoesNotRollBackWhenAnotherWriterStarts() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            view.setMultiStroke(false);
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 70, 20, 20);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 70, 100, 100);
            assertEquals(1,events.size()); assertEquals("erase",events.get(0).optString("mode"));
            motion(view, MotionEvent.ACTION_DOWN, 22, 1, 2, 150, 50);
            motion(view, MotionEvent.ACTION_UP, 22, 1, 2, 180, 50);
            motion(view, MotionEvent.ACTION_UP, 11, 1, 70, 120, 100);
            assertEquals(4,events.size());
            for(JSObject event:events) assertNotEquals("A second writer must not restore erased ink", "cancel",event.optString("phase"));
            assertEquals("erase",events.get(3).optString("mode")); assertEquals("end",events.get(3).optString("phase"));
        });
    }
    @Test public void movingPalmCanBeginErasingWhileAnotherContactWrites() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for(boolean multi:new boolean[]{false,true}) {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            view.setMultiStroke(multi);
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 70, 20, 20);
            motion(view, MotionEvent.ACTION_DOWN, 22, 1, 2, 150, 50);
            motion(view, MotionEvent.ACTION_MOVE, 11, 1, 70, 80, 80);
            motion(view, MotionEvent.ACTION_UP, 22, 1, 2, 180, 50);
            motion(view, MotionEvent.ACTION_UP, 11, 1, 70, 100, 80);
            assertEquals(4, events.size());
            assertEquals("pen", events.get(0).optString("mode"));
            assertEquals("erase", events.get(1).optString("mode"));
            for (JSObject event : events) assertNotEquals("cancel", event.optString("phase"));
            }
        });
    }
    @Test public void explicitEraserStartsImmediatelyForLargeAndSmallContacts() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (int size : new int[]{2, 70}) {
                List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "erase");
                view.setMultiStroke(false);
                motion(view, MotionEvent.ACTION_DOWN, 11, 1, size, 20, 20);
                assertEquals(1, events.size());
                assertEquals("erase", events.get(0).optString("mode"));
                motion(view, MotionEvent.ACTION_UP, 11, 1, size, 80, 80);
                assertEquals("end", events.get(1).optString("phase"));
            }
        });
    }
    @Test public void multiContactWritingHonorsExplicitlyDisabledPalmErasure() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>(); NativeInkView view = surface(events, "pen");
            view.configure("no-palm",true,0,0,1,4,1,1,"#ff0000",false,36,Collections.emptyList(),null,0,"pen",false,60,null);
            motion(view, MotionEvent.ACTION_DOWN, 11, 1, 70, 20, 20);
            motion(view, MotionEvent.ACTION_POINTER_DOWN | (1 << 8), 11, 2, 70, 40, 40);
            motion(view, MotionEvent.ACTION_MOVE, 11, 2, 80, 80, 80);
            motion(view, MotionEvent.ACTION_POINTER_UP | (1 << 8), 11, 2, 80, 100, 100);
            motion(view, MotionEvent.ACTION_UP, 11, 1, 80, 120, 120);
            assertEquals(4, events.size());
            for (JSObject event : events) assertEquals("pen", event.optString("mode"));
        });
    }
    @Test public void nativeBrushKeepsFactoryFootprintAndLatestSampleVisible() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeBrush brush = new NativeBrush(15, 1, 45, true);
            PaintFixture pixels = new PaintFixture();
            try {
                brush.add(40,40,.5f); brush.draw(pixels.canvas,pixels.paint);
                assertTrue(Color.alpha(pixels.bitmap.getPixel(54,40))>0);
                assertEquals(0,Color.alpha(pixels.bitmap.getPixel(40,54)));
                for(int x=50;x<150;x+=10) brush.add(x,40,.5f);
                brush.draw(pixels.canvas,pixels.paint);
                assertTrue("Latest real point is visible before lift",Color.alpha(pixels.bitmap.getPixel(140,40))>0);
            } finally { pixels.bitmap.recycle(); }
        });
    }
    @Test public void retainedTilesApplyOpacityOnceAcrossTileEdgesAndMovingTips() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeInkRaster raster=new NativeInkRaster(600,200);
            android.graphics.Paint paint=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            paint.setStyle(android.graphics.Paint.Style.STROKE); paint.setStrokeWidth(20); paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
            android.graphics.Path body=new android.graphics.Path(); body.moveTo(20,60); body.lineTo(510,60); raster.commit(body,paint);
            android.graphics.Path tip=new android.graphics.Path(); tip.moveTo(250,60); tip.lineTo(290,60);
            paint.setColor(Color.RED); paint.setAlpha(110);
            Bitmap pixels=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
            try {
                Canvas canvas=new Canvas(pixels); raster.draw(canvas,paint,tip,1);
                for(int x:new int[]{40,250,255,256,257,275,500}) assertEquals("Single opacity including tip overlap and tile seam",110,Color.alpha(pixels.getPixel(x,60)));
                pixels.eraseColor(Color.TRANSPARENT); tip.rewind(); tip.moveTo(250,60); tip.lineTo(250,120);
                android.graphics.Path newer=new android.graphics.Path(); newer.moveTo(30,150); newer.lineTo(80,150);
                raster.commit(newer,paint);
                android.graphics.Path cut=new android.graphics.Path(); cut.addRect(45,45,65,75,android.graphics.Path.Direction.CW);
                raster.erase(cut,0);
                raster.draw(canvas,paint,tip,2);
                assertEquals(110,Color.alpha(pixels.getPixel(250,110)));
                assertEquals("Changes outside the moving tip are retained",110,Color.alpha(pixels.getPixel(55,150)));
                assertEquals("Erased stable pixels are not replayed",0,Color.alpha(pixels.getPixel(55,60)));
                pixels.eraseColor(Color.TRANSPARENT); tip.rewind(); tip.moveTo(500,60); tip.lineTo(500,100);
                raster.draw(canvas,paint,tip,3); assertEquals("Old provisional tip is not baked into retained ink",0,Color.alpha(pixels.getPixel(250,110)));
                assertEquals(110,Color.alpha(pixels.getPixel(500,90)));
            } finally { pixels.recycle(); }
        });
    }
    @Test public void retainedCoverageUsesThePenGradientRatherThanOpaqueBlack() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeInkRaster raster=new NativeInkRaster(600,200);
            android.graphics.Paint paint=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            paint.setStyle(android.graphics.Paint.Style.STROKE); paint.setStrokeWidth(20);
            android.graphics.Path body=new android.graphics.Path(); body.moveTo(20,60); body.lineTo(580,60); raster.commit(body,paint);
            paint.setShader(new android.graphics.LinearGradient(0,0,600,0,Color.RED,Color.BLUE,android.graphics.Shader.TileMode.CLAMP));
            Bitmap pixels=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
            try {
                raster.draw(new Canvas(pixels),paint,new android.graphics.Path(),1);
                int first=pixels.getPixel(40,60),last=pixels.getPixel(560,60);
                assertTrue(Color.red(first)>Color.blue(first)); assertTrue(Color.blue(last)>Color.red(last));
                assertEquals(255,Color.alpha(pixels.getPixel(256,60)));
            } finally { pixels.recycle(); }
        });
    }
    @Test public void clippedCoverageAndCancelledErasuresKeepTheCorrectTilePixels() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeInkRaster raster=new NativeInkRaster(600,200);
            android.graphics.Paint paint=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            paint.setStyle(android.graphics.Paint.Style.STROKE);paint.setStrokeWidth(20);
            android.graphics.Path body=new android.graphics.Path();body.moveTo(20,60);body.lineTo(580,60);
            raster.commit(body,paint);raster.finish(new android.graphics.Path(),paint,0);
            android.graphics.Path first=new android.graphics.Path();first.addRect(230,40,280,80,android.graphics.Path.Direction.CW);
            android.graphics.Path second=new android.graphics.Path();second.addRect(500,40,540,80,android.graphics.Path.Direction.CW);
            raster.eraseFinished("first",first,new android.graphics.RectF(230,40,280,80));
            raster.eraseFinished("second",second,new android.graphics.RectF(500,40,540,80));
            paint.setColor(Color.RED);paint.setAlpha(110);
            Bitmap pixels=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
            try {
                Canvas canvas=new Canvas(pixels);
                for(int left=0;left<600;left+=256){
                    int saved=canvas.save();canvas.clipRect(left,0,Math.min(600,left+256),200);
                    raster.draw(canvas,paint,new android.graphics.Path(),1);canvas.restoreToCount(saved);
                }
                assertEquals(110,Color.alpha(pixels.getPixel(40,60)));
                assertEquals(0,Color.alpha(pixels.getPixel(255,60)));
                assertEquals(0,Color.alpha(pixels.getPixel(256,60)));
                assertEquals(0,Color.alpha(pixels.getPixel(520,60)));
                java.util.List<android.graphics.RectF> restored = new java.util.ArrayList<>();
                raster.cancelFinishedErase("first", damage -> restored.add(new android.graphics.RectF(damage)));
                assertEquals(2, restored.size());
                assertTrue(restored.stream().allMatch(damage -> damage.right <= 512));
                // Reuse the cancelled tile in another erase, then undo the other gesture.
                raster.eraseFinished("third",first,new android.graphics.RectF(230,40,280,80));
                raster.cancelFinishedErase("second", damage -> {});
                pixels.eraseColor(Color.TRANSPARENT);raster.draw(canvas,paint,new android.graphics.Path(),2);
                assertEquals(0,Color.alpha(pixels.getPixel(256,60)));
                assertEquals(110,Color.alpha(pixels.getPixel(520,60)));
                raster.cancelFinishedErase("third", damage -> {});
                pixels.eraseColor(Color.TRANSPARENT);raster.draw(canvas,paint,new android.graphics.Path(),3);
                assertEquals(110,Color.alpha(pixels.getPixel(255,60)));
                assertEquals(110,Color.alpha(pixels.getPixel(256,60)));
            } finally { pixels.recycle(); }
        });
    }
    @Test public void singleContactModeStillUsesNativeInkWithoutAcceptingASecondWriter() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events=new ArrayList<>(); NativeInkView view=surface(events,"pen"); view.setMultiStroke(false);
            motion(view,MotionEvent.ACTION_DOWN,11,1,2,20,20);
            motion(view,MotionEvent.ACTION_DOWN,22,1,2,80,80);
            motion(view,MotionEvent.ACTION_UP,22,1,2,100,80);
            motion(view,MotionEvent.ACTION_UP,11,1,2,120,20);
            assertEquals(2,events.size()); assertEquals("end",events.get(1).optString("phase"));
        });
    }
    @Test public void mergedInfraredInterfacesKeepIndependentGestureLifetimes() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events=new ArrayList<>(); NativeInkView view=surface(events,"pen");
            long now=SystemClock.uptimeMillis();
            streamMotion(view,MotionEvent.ACTION_DOWN,now-100,now,20);
            streamMotion(view,MotionEvent.ACTION_DOWN,now-50,now,80);
            streamMotion(view,MotionEvent.ACTION_MOVE,now-100,now+10,40);
            streamMotion(view,MotionEvent.ACTION_CANCEL,now-100,now+20,40);
            streamMotion(view,MotionEvent.ACTION_UP,now-50,now+30,120);
            assertEquals(4,events.size()); assertEquals("cancel",events.get(2).optString("phase"));
            assertEquals(events.get(1).optString("id"),events.get(3).optString("id")); assertEquals("end",events.get(3).optString("phase"));
        });
    }
    private static void streamMotion(NativeInkView view,int action,long down,long time,float x) {
        MotionEvent.PointerProperties property=new MotionEvent.PointerProperties(); property.id=0; property.toolType=MotionEvent.TOOL_TYPE_STYLUS;
        MotionEvent.PointerCoords point=new MotionEvent.PointerCoords(); point.x=x; point.y=50; point.pressure=.5f;
        MotionEvent event=MotionEvent.obtain(down,time,action,1,new MotionEvent.PointerProperties[]{property},new MotionEvent.PointerCoords[]{point},0,0,1,1,17,0,InputDevice.SOURCE_STYLUS,0);
        try { assertTrue(view.onTouchEvent(event)); } finally { event.recycle(); }
    }
    private static final class PaintFixture {
        final Bitmap bitmap=Bitmap.createBitmap(200,200,Bitmap.Config.ARGB_8888);
        final Canvas canvas=new Canvas(bitmap);
        final android.graphics.Paint paint=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        PaintFixture() { paint.setColor(Color.RED); paint.setStyle(android.graphics.Paint.Style.FILL); }
    }
    @Test public void nativePenDrawsLocallyAndOnlySendsContactBoundaries() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            List<JSObject> events = new ArrayList<>();
            NativeInkView view = surface(events, "pen");
            touch(view, MotionEvent.ACTION_DOWN, 20, 20);
            for (int i = 30; i <= 90; i += 10) touch(view, MotionEvent.ACTION_MOVE, i, i);
            assertEquals("Move samples must stay native", 1, events.size());
            touch(view, MotionEvent.ACTION_UP, 100, 100);
            assertEquals(2, events.size());
            assertEquals("end", events.get(1).optString("phase"));
            assertTrue(events.get(1).optJSONArray("points").length() > 2);
            Bitmap pixels = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
            try {
                view.paintCanvas(new Canvas(pixels));
                assertTrue(Color.alpha(pixels.getPixel(50, 50)) > 0);
                view.acknowledge(events.get(1).optString("id"));
                pixels.eraseColor(Color.TRANSPARENT); view.paintCanvas(new Canvas(pixels));
                assertEquals(Color.TRANSPARENT, pixels.getPixel(50, 50));
            } finally { pixels.recycle(); }
        });
    }
    @Test public void regionEraseAndSelectorHaveCompleteNativeFill() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (String mode : new String[]{"select", "regionErase"}) {
                List<JSObject> events = new ArrayList<>();
                NativeInkView view = surface(events, mode);
                touch(view, MotionEvent.ACTION_DOWN, 50, 50);
                touch(view, MotionEvent.ACTION_MOVE, 150, 50);
                touch(view, MotionEvent.ACTION_MOVE, 150, 150);
                touch(view, MotionEvent.ACTION_UP, 50, 150);
                assertEquals(2, events.size());
                assertEquals(mode, events.get(1).optString("mode"));
                Bitmap pixels = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
                try {
                    view.paintCanvas(new Canvas(pixels));
                    assertEquals(mode.equals("regionErase") ? 48 : 128, Color.alpha(pixels.getPixel(100, 100)));
                } finally { pixels.recycle(); }
            }
        });
    }
    @Test public void liftedEraserCursorsDisappearBeforeDelayedAcknowledgement() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            for (String mode : new String[]{"erase", "pen"}) {
                List<JSObject> events = new ArrayList<>();
                NativeInkView view = surface(events, mode);
                float major = mode.equals("pen") ? 70 : 2;
                Bitmap pixels = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
                Bitmap empty = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888);
                try {
                    for (int position : new int[]{40, 130}) {
                        motion(view, MotionEvent.ACTION_DOWN, 11, 1, major, position, position);
                        motion(view, MotionEvent.ACTION_MOVE, 11, 1, major, position + 20, position + 20);
                        pixels.eraseColor(Color.TRANSPARENT);
                        view.paintCanvas(new Canvas(pixels));
                        assertFalse("Active explicit/palm eraser has a visible cursor", pixels.sameAs(empty));
                        motion(view, MotionEvent.ACTION_UP, 11, 1, major, position + 20, position + 20);
                        assertEquals("end", events.get(events.size() - 1).optString("phase"));
                        pixels.eraseColor(Color.TRANSPARENT);
                        view.paintCanvas(new Canvas(pixels));
                        assertTrue("Lifted cursors must not wait for any WebView ACK", pixels.sameAs(empty));
                    }
                } finally { pixels.recycle(); empty.recycle(); }
            }
        });
    }
    private static NativeInkView surface(List<JSObject> events, String mode) {
        android.content.Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        FrameLayout parent = new FrameLayout(context);
        NativeInkView view = new NativeInkView(context, events::add);
        parent.addView(view, new FrameLayout.LayoutParams(200, 200));
        view.layout(0, 0, 200, 200);
        view.configure(mode, true, 0, 0, 1, 4, 1, 1, "#ff0000", false, 36, Collections.emptyList(), null, 0, mode, true, 60, null);
        return view;
    }
    private static final java.util.Map<Integer,Long> downTimes=new java.util.HashMap<>();
    private static void fingers(NativeInkView view,int action,int[] ids,float x,boolean batch) {
        MotionEvent.PointerProperties[] properties=new MotionEvent.PointerProperties[ids.length];
        MotionEvent.PointerCoords[] points=new MotionEvent.PointerCoords[ids.length];
        for(int i=0;i<ids.length;i++){
            properties[i]=new MotionEvent.PointerProperties();properties[i].id=ids[i];properties[i].toolType=MotionEvent.TOOL_TYPE_FINGER;
            points[i]=new MotionEvent.PointerCoords();points[i].x=x;points[i].y=20+ids[i]*36;
            points[i].pressure=.5f;points[i].touchMajor=points[i].touchMinor=2;
        }
        long now=SystemClock.uptimeMillis();if(action==MotionEvent.ACTION_DOWN)downTimes.put(11,now);
        MotionEvent event=MotionEvent.obtain(downTimes.get(11),now,action,ids.length,properties,points,0,0,1,1,11,0,InputDevice.SOURCE_TOUCHSCREEN,0);
        try {
            if(batch){for(MotionEvent.PointerCoords point:points)point.x+=20;event.addBatch(now+1,points,0);}
            assertTrue(view.onTouchEvent(event));
        } finally { event.recycle(); }
    }
    private static void touch(NativeInkView view, int action, float x, float y) {
        long now = SystemClock.uptimeMillis();
        if(action==MotionEvent.ACTION_DOWN) downTimes.put(0,now);
        MotionEvent event = MotionEvent.obtain(downTimes.getOrDefault(0,now), now, action, x, y, 0);
        try { assertTrue(view.onTouchEvent(event)); } finally { event.recycle(); }
    }
    private static void motion(NativeInkView view, int action, int device, int count, float major, float x, float y) {
        motion(view,action,device,count,major,major,x,y);
    }
    private static void motion(NativeInkView view, int action, int device, int count, float major,float minor, float x, float y) {
        motion(view, action, device, count, major, minor, x, y, null);
    }
    private static void motion(NativeInkView view, int action, int device, int count, float major,
            float minor, float x, float y, float[] pressures) {
        MotionEvent.PointerProperties[] properties=new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coordinates=new MotionEvent.PointerCoords[count];
        for(int i=0;i<count;i++) {
            properties[i]=new MotionEvent.PointerProperties(); properties[i].id=i; properties[i].toolType=MotionEvent.TOOL_TYPE_FINGER;
            coordinates[i]=new MotionEvent.PointerCoords(); coordinates[i].x=x+i*3; coordinates[i].y=y+i*3;
            coordinates[i].pressure=pressures == null ? .5f : pressures[i]; coordinates[i].touchMajor=major; coordinates[i].touchMinor=minor;
        }
        long now=SystemClock.uptimeMillis();
        if(action==MotionEvent.ACTION_DOWN) downTimes.put(device,now);
        MotionEvent event=MotionEvent.obtain(downTimes.getOrDefault(device,now),now,action,count,properties,coordinates,0,0,1,1,device,0,InputDevice.SOURCE_TOUCHSCREEN,0);
        try { assertTrue(view.onTouchEvent(event)); } finally { event.recycle(); }
    }
}
