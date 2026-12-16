package com.fcjy.fcboard;

import android.view.MotionEvent;

import android.graphics.*;
import android.widget.FrameLayout;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Actual Android pixels for retained scene composition, with no WebView. */
@RunWith(AndroidJUnit4.class)
public class NativeSceneTest {
    private static String packed(float... values) {
        java.nio.ByteBuffer buffer = java.nio.ByteBuffer.allocate(values.length * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        buffer.asFloatBuffer().put(values);
        return android.util.Base64.encodeToString(buffer.array(), android.util.Base64.NO_WRAP);
    }
    private static JSONObject ink(String id,String order,String path,String color,boolean editable,long through)throws Exception{
        return new JSONObject().put("id",id).put("order",order).put("version",1).put("nonce",1).put("through",through).put("ink",editable)
            .put("bounds",new JSONArray("[0,0,600,200]")).put("path",path).put("nib","").put("transform",new JSONArray("[0,0,0,0,0]"))
            .put("color",color).put("opacity",0.5).put("strokeWidth",20);
    }
    private static JSONObject update(JSONArray nodes,boolean reset)throws Exception{
        return new JSONObject().put("width",600).put("height",200).put("zoom",1).put("scrollX",0).put("scrollY",0).put("reset",reset)
            .put("nodes",nodes).put("removals",new JSONArray());
    }
    private static NativeSceneView surface(){
        android.content.Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeSceneView view=new NativeSceneView(context);new FrameLayout(context).addView(view);view.layout(0,0,600,200);return view;
    }
    private static Bitmap pixels(NativeSceneView view){Bitmap bitmap=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);view.paintCanvas(new Canvas(bitmap));return bitmap;}
    @Test public void erasingTheLastInkRetiresTilesAndRestoresSolidBackground() throws Exception {
        NativeScene worker = new NativeScene();
        JSONObject stroke = ink("ink", "a0", "M20 60 L580 60", "#ff0000", true, 0);
        NativeScene.Frame first = worker.synchronize(
            update(new JSONArray().put(stroke), true).put("backgroundColor", "#ffffff"),
            1, 0, java.util.Collections.emptyList());
        android.graphics.Path sweep = NativeSceneView.sweep(0, 60, 600, 60, 30, 30);
        android.graphics.RectF bounds = new android.graphics.RectF();
        sweep.computeBounds(bounds, true);
        NativeScene.Cut cut = new NativeScene.Cut("erase", 1, sweep, bounds);
        NativeScene.Frame cleared = worker.synchronize(update(new JSONArray(), false)
            .put("removals", new JSONArray().put("ink"))
            .put("erasureRemovals", new JSONArray().put("ink"))
            .put("eraseThrough", 1), 1, 1, java.util.Collections.singletonList(cut));
        assertEquals(first.tiles.keySet(), cleared.tiles.keySet());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            view.apply(first);
            assertNull(view.uniformColor());
            view.apply(cleared);
            assertEquals(Integer.valueOf(Color.WHITE), view.uniformColor());
        });
    }
    @Test public void factoryPatternUsesNativeAlphaAndSurvivesViewportChanges() throws Exception {
        Bitmap blue = Bitmap.createBitmap(4, 2, Bitmap.Config.ARGB_8888);
        blue.eraseColor(Color.BLUE);
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        assertTrue(blue.compress(Bitmap.CompressFormat.PNG, 100, bytes));
        blue.recycle();
        JSONObject pattern = new JSONObject()
            .put("source", "data:image/png;base64," + android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP))
            .put("opacity", 150 / 255.0);
        NativeScene worker = new NativeScene();
        NativeSceneView view = surface();
        view.apply(worker.synchronize(update(new JSONArray(), true)
            .put("backgroundColor", "#ff0000").put("backgroundPattern", pattern), 1, 0, java.util.Collections.emptyList()));
        Bitmap first = pixels(view);
        int expected = Color.rgb(105, 0, 150);
        try { assertEquals(expected, first.getPixel(50, 50)); } finally { first.recycle(); }

        view.apply(worker.synchronize(update(new JSONArray(), false).put("scrollX", 35), 1, 0, java.util.Collections.emptyList()));
        Bitmap scrolled = pixels(view);
        try { assertEquals(expected, scrolled.getPixel(50, 50)); } finally { scrolled.recycle(); }

        view.apply(worker.synchronize(update(new JSONArray(), false).put("backgroundColor", "#ffffff"), 1, 0, java.util.Collections.emptyList()));
        Bitmap solid = pixels(view);
        try { assertEquals(Color.WHITE, solid.getPixel(50, 50)); } finally { solid.recycle(); }
    }

    @Test public void surfaceRetainsAlphaAndGradientAfterSmallDamage() throws Exception {
        java.util.concurrent.CountDownLatch first=new java.util.concurrent.CountDownLatch(1),second=new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicInteger phase=new java.util.concurrent.atomic.AtomicInteger();
        java.util.concurrent.atomic.AtomicReference<NativeCanvasView> target=new java.util.concurrent.atomic.AtomicReference<>();
        try(androidx.test.core.app.ActivityScenario<MainActivity> scenario=androidx.test.core.app.ActivityScenario.launch(MainActivity.class)){
            scenario.onActivity(activity->{
                NativeInkRaster ink=new NativeInkRaster(600,200);
                Paint color=new Paint(Paint.ANTI_ALIAS_FLAG);color.setStyle(Paint.Style.STROKE);color.setStrokeWidth(20);
                Path line=new Path();line.moveTo(20,60);line.lineTo(580,75);ink.commit(line,color);
                color.setAlpha(110);color.setShader(new LinearGradient(0,0,600,0,Color.RED,Color.BLUE,Shader.TileMode.CLAMP));
                NativeCanvasView view=new NativeCanvasView(activity,activity.inkWork){
                    private int painted;
                    @Override protected void paintCanvas(Canvas canvas){
                        painted=phase.get();
                        ink.draw(canvas,color,new Path(),painted);
                        Paint marker=new Paint();marker.setColor(Color.BLUE);canvas.drawRect(500,110,540,150,marker);
                        marker.setColor(painted==0?Color.RED:Color.GREEN);canvas.drawRect(20,20,40,40,marker);
                    }
                    @Override protected void onFramePosted(long version){if(painted==0)first.countDown();else second.countDown();}
                };
                target.set(view);activity.addContentView(view,new android.view.ViewGroup.LayoutParams(600,200));
            });
            assertTrue("Initial surface frame is posted",first.await(15,java.util.concurrent.TimeUnit.SECONDS));
            scenario.onActivity(activity->{phase.set(1);target.get().requestRender(new RectF(20,20,40,40));});
            assertTrue("Damaged frame is posted",second.await(10,java.util.concurrent.TimeUnit.SECONDS));
            Bitmap output=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
            try{
                java.util.concurrent.CountDownLatch copied=new java.util.concurrent.CountDownLatch(1);
                java.util.concurrent.atomic.AtomicInteger status=new java.util.concurrent.atomic.AtomicInteger(-1);
                android.view.PixelCopy.request(target.get().getHolder().getSurface(),output,result->{status.set(result);copied.countDown();},new android.os.Handler(android.os.Looper.getMainLooper()));
                assertTrue(copied.await(10,java.util.concurrent.TimeUnit.SECONDS));assertEquals(android.view.PixelCopy.SUCCESS,status.get());
                assertEquals(Color.GREEN,output.getPixel(30,30));assertEquals("Undamaged tiles survive a small invalidation",Color.BLUE,output.getPixel(520,130));
                assertEquals(110,Color.alpha(output.getPixel(40,61)),1);assertEquals(110,Color.alpha(output.getPixel(560,74)),1);
                assertTrue(Color.red(output.getPixel(40,61))>Color.blue(output.getPixel(40,61)));
                assertTrue(Color.blue(output.getPixel(560,74))>Color.red(output.getPixel(560,74)));
                boolean antialiased=false;
                for(int y=49;y<87&&!antialiased;y++)for(int x=30;x<570;x++){int alpha=Color.alpha(output.getPixel(x,y));if(alpha>0&&alpha<109){antialiased=true;break;}}
                assertTrue("Subpixel ink edges survive surface composition",antialiased);
            }finally{output.recycle();}
        }
    }
    @Test public void brushStampsUseExactNativeEllipsesAndPreserveOpacity()throws Exception{
        JSONObject brush=ink("brush","a0","","#ff0000",true,0).put("strokeWidth",0)
            .put("brush",new JSONObject().put("angle",0).put("samples",packed(100,60,40,110,60,40)));
        brush.remove("path");
        NativeScene scene=new NativeScene();NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(brush),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);Bitmap output=pixels(view);
            try{assertEquals(128,Color.alpha(output.getPixel(105,60)));assertEquals(128,Color.alpha(output.getPixel(84,60)));assertEquals(0,Color.alpha(output.getPixel(100,75)));}
            finally{output.recycle();}
        });
    }
    @Test public void pressureStrokeReplaysAcrossTilesAndStampGroupsAfterTranslation() throws Exception {
        float[] data = new float[160 * 3];
        for (int i = 0; i < 160; i++) {
            data[3*i] = i*3;
            data[3*i+1] = 20;
            data[3*i+2] = 16;
        }
        JSONObject stroke = ink("long","a0","","#ff0000",true,0).put("strokeWidth",0)
            .put("transform", new JSONArray("[64,40,0,0,0]"))
            .put("brush",new JSONObject().put("aspect",1).put("samples",packed(data)));
        NativeScene.Frame frame = new NativeScene().synchronize(update(new JSONArray().put(stroke),true),
            1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            view.apply(frame);
            Bitmap output = pixels(view);
            try {
                for (int x = 64; x <= 541; x++) assertEquals(128, Color.alpha(output.getPixel(x,60)));
                assertEquals(0, Color.alpha(output.getPixel(250,20)));
            } finally { output.recycle(); }
        });
    }
    @Test public void opaqueInkIsClippedAndRestoredOnTheFirstFrameAfterReturningToItsPage() throws Exception {
        NativeScene worker = new NativeScene();
        JSONObject stroke = ink("ink", "a0", "M20 60 L580 60", "#ff0000", true, 0)
            .put("opacity", 1).put("clip", new JSONArray("[30,30,520,80,0]"));
        JSONObject page = update(new JSONArray().put(stroke), true).put("backgroundColor", "#ffffff");
        NativeScene.Frame first = worker.synchronize(page, 1, 0, java.util.Collections.emptyList());
        NativeScene.Frame empty = worker.synchronize(update(new JSONArray(), true)
            .put("backgroundColor", "#ffffff"), 1, 0, java.util.Collections.emptyList());
        NativeScene.Frame restored = worker.synchronize(page, 1, 0, java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            view.apply(first);
            view.apply(empty);
            Bitmap blank = pixels(view);
            try { assertEquals(Color.WHITE, blank.getPixel(256, 60)); }
            finally { blank.recycle(); }
            view.apply(restored);
            Bitmap output = pixels(view);
            try {
                assertEquals(Color.WHITE, output.getPixel(25, 60));
                assertEquals(Color.RED, output.getPixel(255, 60));
                assertEquals(Color.RED, output.getPixel(256, 60));
                assertEquals(Color.WHITE, output.getPixel(555, 60));
            } finally { output.recycle(); }
        });
    }

    @Test public void retainedPixelsEraseAcrossTileSeamsWithoutAnyJavascriptAcknowledgement()throws Exception{
        NativeScene scene=new NativeScene();NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,-1)),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);
            Bitmap before=pixels(view);assertEquals(128,Color.alpha(before.getPixel(256,60)));before.recycle();
            view.erase("erase",250,20,270,100,24,28);
            Bitmap after=pixels(view);
            try{assertEquals(0,Color.alpha(after.getPixel(255,60)));assertEquals(0,Color.alpha(after.getPixel(256,60)));assertEquals(128,Color.alpha(after.getPixel(100,60)));assertEquals(128,Color.alpha(after.getPixel(500,60)));}
            finally{after.recycle();}
        });
    }
    @Test public void selectingAnUnderlyingStrokePreservesIdleStackingOrder()throws Exception{
        NativeScene scene=new NativeScene();
        JSONObject data=update(new JSONArray().put(ink("under","a0","M20 60 L580 60","#ff0000",true,0)).put(ink("over","a1","M20 60 L580 60","#0000ff",true,0)),true)
            .put("selectionIds",new JSONArray().put("under")).put("selectionBounds",new JSONArray("[20,50,580,70]"));
        NativeScene.Frame frame=scene.synchronize(data,1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);Bitmap idle=pixels(view);
            try{int color=idle.getPixel(100,60);assertTrue("Upper blue stroke stays above the selected red stroke",Color.blue(color)>Color.red(color));}finally{idle.recycle();}
        });
    }
    @Test public void selectingAndClearingOneObjectDoesNotReplayTenThousandDistantStrokes()throws Exception{
        NativeScene scene=new NativeScene();JSONArray nodes=new JSONArray();
        nodes.put(ink("chosen","a00000","M20 60 L140 60","#ff0000",true,0).put("bounds",new JSONArray("[20,50,140,70]")));
        for(int i=0;i<10000;i++)nodes.put(ink("history"+i,"b"+String.format(java.util.Locale.ROOT,"%05d",i),"M300 100 L430 100","#0000ff",true,0).put("bounds",new JSONArray("[290,90,440,110]")));
        NativeScene.Frame first=scene.synchronize(update(nodes,true),1,0,java.util.Collections.emptyList());
        NativeScene.Frame selected=scene.synchronize(update(new JSONArray(),false).put("selectionIds",new JSONArray().put("chosen")).put("selectionBounds",new JSONArray("[20,50,140,70]")),1,0,java.util.Collections.emptyList());
        assertEquals("Selection only rebuilds its own tile",1,selected.tiles.size());
        assertEquals("The prior idle composite is reused",1,selected.rasterizedNodes);
        assertFalse(selected.tiles.containsKey(NativeScene.key(1,0)));
        NativeScene.Frame cleared=scene.synchronize(update(new JSONArray(),false),1,0,java.util.Collections.emptyList());
        assertEquals(1,cleared.tiles.size());assertEquals(0,cleared.rasterizedNodes);assertTrue(cleared.selected.isEmpty());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(first);view.apply(selected);Bitmap chosen=pixels(view);
            try{assertEquals(128,Color.alpha(chosen.getPixel(60,60)));assertEquals(255,Color.blue(chosen.getPixel(350,100)));}finally{chosen.recycle();}
            view.apply(cleared);Bitmap restored=pixels(view);
            try{assertEquals(128,Color.alpha(restored.getPixel(60,60)));assertEquals(255,Color.blue(restored.getPixel(350,100)));}finally{restored.recycle();}
        });
    }

    @Test public void singleLayerSnapshotSharesPixelsUntilEitherOwnerWrites() {
        NativeScene.Tile worker = new NativeScene.Tile(0, 0);
        NativeScene.Part ink = new NativeScene.Part(true, 0);
        worker.parts.add(ink);
        ink.pixels.setPixel(1, 1, Color.RED);
        NativeScene.Tile published = worker.snapshot(0);
        assertSame(worker.pixels(), published.pixels());
        published.parts.get(0).writable().setPixel(1, 1, Color.TRANSPARENT);
        assertEquals(Color.RED, worker.pixels().getPixel(1, 1));
        ink.writable().setPixel(1, 1, Color.BLUE);
        assertEquals(Color.TRANSPARENT, published.pixels().getPixel(1, 1));
    }

    @Test public void inkWrittenDuringEraseCollapsesOnlyAfterItsCutoffIsAcknowledged() throws Exception {
        NativeScene scene = new NativeScene();
        scene.synchronize(update(new JSONArray().put(ink("old","a0","M20 60 L200 60","#ff0000",true,0)),true),
            1,0,java.util.Collections.emptyList());
        JSONObject fresh = ink("fresh","a1","M20 90 L200 90","#0000ff",true,-1).put("inkBirth",1);
        NativeScene.Frame pending = scene.synchronize(update(new JSONArray().put(fresh),false),
            1,1,java.util.Collections.emptyList());
        long cell = NativeScene.key(0,0);
        assertEquals(2, pending.tiles.get(cell).parts.size());
        Path path = NativeSceneView.sweep(80,60,80,90,30,30);
        RectF bounds = new RectF();
        path.computeBounds(bounds,true);
        NativeScene.Frame confirmed = scene.synchronize(update(new JSONArray(),false).put("eraseThrough",1),
            1,1,java.util.Collections.singletonList(new NativeScene.Cut("wipe",1,path,bounds)));
        NativeScene.Tile tile = confirmed.tiles.get(cell);
        Rect patch = confirmed.eraseDamage.get(cell);
        assertNotNull(patch);
        assertTrue(patch.contains(80,60));
        assertFalse(patch.contains(200,60));
        assertEquals(1, tile.parts.size());
        assertEquals(0, tile.pixels().getPixel(80,60));
        assertEquals(128, Color.alpha(tile.pixels().getPixel(80,90)));
        assertEquals(128, Color.alpha(pending.tiles.get(cell).pixels().getPixel(80,60)));
    }

    @Test public void appendingInkDoesNotRasterizeHistoryOrMutateAnInstalledFrame()throws Exception{
        NativeScene scene=new NativeScene();
        NativeScene.Frame first=scene.synchronize(update(new JSONArray().put(ink("old","a0","M20 60 L580 60","#ff0000",true,0)),true),1,0,java.util.Collections.emptyList());
        NativeScene.Frame next=scene.synchronize(update(new JSONArray().put(ink("new","a1","M20 140 L580 140","#0000ff",true,1)),false).put("eraseThrough",1),1,1,java.util.Collections.emptyList());
        assertEquals("Only the new stroke in each of three tiles",3,next.rasterizedNodes);
        for(NativeScene.Tile tile:next.tiles.values())assertEquals("Acknowledged ink shares one part",1,tile.parts.size());
        assertEquals(0,Color.alpha(first.tiles.get(NativeScene.key(0,0)).pixels().getPixel(100,140)));
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(first);view.erase("pending",90,40,110,80,30,30);view.apply(next);view.cancelErase("pending");
            Bitmap output=pixels(view);try{assertEquals(128,Color.alpha(output.getPixel(100,60)));assertEquals(128,Color.alpha(output.getPixel(100,140)));}finally{output.recycle();}
        });
    }
    @Test public void clearPreservesLockedInkAndInterleavedObjectPixels()throws Exception{
        Bitmap image=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);Canvas canvas=new Canvas(image);Paint paint=new Paint();paint.setColor(Color.BLUE);canvas.drawRect(240,40,280,80,paint);
        java.io.ByteArrayOutputStream bytes=new java.io.ByteArrayOutputStream();image.compress(Bitmap.CompressFormat.PNG,100,bytes);image.recycle();
        JSONObject object=new JSONObject().put("id","image").put("order","a1").put("version",1).put("nonce",1).put("through",-1).put("ink",false).put("bounds",new JSONArray("[0,0,600,200]"))
            .put("bitmap","data:image/png;base64,"+android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP));
        NativeScene scene=new NativeScene();NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(ink("under","a0","M20 60 L580 60","#ff0000",true,-1)).put(object)
            .put(ink("locked","a2","M20 100 L580 100","#00ff00",false,-1)),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);view.erase("erase",250,20,270,140,32,32);Bitmap output=pixels(view);
            try{assertEquals(Color.BLUE,output.getPixel(256,60));assertEquals(128,Color.alpha(output.getPixel(256,100)));assertEquals(0,Color.alpha(output.getPixel(239,60)));}
            finally{output.recycle();}
        });
    }
    @Test public void lateVectorTilesCannotResurrectANewerSweepAndAuthoritativeUndoRestoresInk()throws Exception{
        NativeScene scene=new NativeScene();JSONObject node=ink("ink","a0","M20 60 L580 60","#ff0000",true,-1);
        NativeScene.Frame first=scene.synchronize(update(new JSONArray().put(node),true),1,0,java.util.Collections.emptyList());
        NativeScene.Frame late=scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,0)),false),1,0,java.util.Collections.emptyList());
        NativeScene.Frame restored=scene.synchronize(update(new JSONArray().put(node),false).put("eraseThrough",1),1,1,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(first);view.erase("erase",250,20,270,100,24,28);view.apply(late);
            Bitmap cut=pixels(view);assertEquals(0,Color.alpha(cut.getPixel(256,60)));cut.recycle();
            view.finishErase("erase");view.apply(restored);Bitmap undo=pixels(view);assertEquals(128,Color.alpha(undo.getPixel(256,60)));undo.recycle();
        });
    }
    @Test public void cancelRestoresOnlyItsRetainedCoverageAndKeepsConcurrentNewInk()throws Exception{
        NativeScene scene=new NativeScene();JSONObject red=ink("first","a0","M20 60 L580 60","#ff0000",true,-1);
        NativeScene.Frame first=scene.synchronize(update(new JSONArray().put(red),true),1,0,java.util.Collections.emptyList());
        JSONObject blue=ink("second","a1","M20 140 L580 140","#0000ff",true,-1);
        NativeScene.Frame concurrent=scene.synchronize(update(new JSONArray().put(blue),false),1,1,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(first);view.erase("erase",250,20,270,100,24,28);view.apply(concurrent);view.cancelErase("erase");
            Bitmap output=pixels(view);try{assertEquals(128,Color.alpha(output.getPixel(256,60)));assertEquals(128,Color.alpha(output.getPixel(256,140)));}finally{output.recycle();}
        });
    }
    @Test public void transformedGradientsAndViewportUseTheSameWorldCoordinates()throws Exception{
        JSONObject node=ink("rotated","a0","M0 0 L100 0","#000000",true,-1)
            .put("transform",new JSONArray("[300,90,0,0,1.5707963267948966]"))
            .put("gradient",new JSONObject().put("coordinates",new JSONArray("[0,0,100,0]")).put("colors",new JSONArray("[\"#ff0000\",\"#0000ff\"]")).put("positions",new JSONArray("[0,1]")));
        NativeScene scene=new NativeScene();NativeScene.Frame rotated=scene.synchronize(update(new JSONArray().put(node),true),1,0,java.util.Collections.emptyList());
        NativeScene.Frame zoomed=scene.synchronize(update(new JSONArray().put(ink("flat","a0","M20 40 L100 40","#ff0000",true,-1)),true).put("zoom",2).put("scrollX",10),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(rotated);Bitmap pixels=pixels(view);
            int first=pixels.getPixel(300,100),last=pixels.getPixel(300,180);
            assertEquals(128,Color.alpha(first));assertTrue(Color.red(first)>Color.blue(first));assertTrue(Color.blue(last)>Color.red(last));assertEquals(0,Color.alpha(pixels.getPixel(350,90)));pixels.recycle();
            view.apply(zoomed);Bitmap zoom=pixels(view);assertEquals(128,Color.alpha(zoom.getPixel(140,80)));assertEquals(0,Color.alpha(zoom.getPixel(140,40)));zoom.recycle();
        });
    }
    @Test public void actualInputHandsOffToPersistentSceneAndErasesBeforeAnyWebViewReply()throws Exception{
        NativeScene scene=new NativeScene();NativeScene.Frame canonical=scene.synchronize(update(new JSONArray().put(ink("committed","a0","M20 60 L580 60","#ff0000",true,-1)),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView retained=surface();java.util.List<com.getcapacitor.JSObject> events=new java.util.ArrayList<>();
            NativeInkView input=new NativeInkView(retained.getContext(),events::add);FrameLayout parent=new FrameLayout(retained.getContext());parent.addView(input);input.layout(0,0,600,200);
            input.configure("pen",true,0,0,1,20,1,.5f,"#ff0000",false,36,java.util.Collections.emptyList(),null,0,"pen",true,60,null);
            input.setRetainedScene(()->retained,true);
            long down=android.os.SystemClock.uptimeMillis();
            for(int action:new int[]{android.view.MotionEvent.ACTION_DOWN,android.view.MotionEvent.ACTION_MOVE,android.view.MotionEvent.ACTION_UP}){
                float x=action==android.view.MotionEvent.ACTION_DOWN?20:action==android.view.MotionEvent.ACTION_MOVE?300:580;
                android.view.MotionEvent event=android.view.MotionEvent.obtain(down,android.os.SystemClock.uptimeMillis(),action,x,60,0);
                try{assertTrue(input.onTouchEvent(event));}finally{event.recycle();}
            }
            String id=events.get(events.size()-1).optString("id");input.acknowledge(id,"committed",true);
            Bitmap before=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);input.paintCanvas(new Canvas(before));assertEquals(128,Color.alpha(before.getPixel(100,60)));before.recycle();
            retained.setInput(input);retained.apply(canonical);Bitmap after=pixels(retained);assertEquals("One opacity after preview handoff",128,Color.alpha(after.getPixel(100,60)));after.recycle();
            input.configure("erase",true,0,0,1,20,1,.5f,"#ff0000",false,36,java.util.Collections.emptyList(),null,0,"erase",true,60,null);
            android.view.MotionEvent erase=android.view.MotionEvent.obtain(down+1,down+1,android.view.MotionEvent.ACTION_DOWN,256,60,0);
            try{assertTrue(input.onTouchEvent(erase));}finally{erase.recycle();}
            MotionEvent move = MotionEvent.obtain(down+1,down+2,MotionEvent.ACTION_MOVE,450,150,0);
            try { assertTrue(input.onTouchEvent(move)); } finally { move.recycle(); }
            Bitmap cut=pixels(retained);assertEquals("Pixels clear before JS has acknowledged eraser start",0,Color.alpha(cut.getPixel(256,60)));cut.recycle();
        });
    }
    @Test public void deletionBeforeFirstInstallationRetiresLiftedInk() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            java.util.List<com.getcapacitor.JSObject> events = new java.util.ArrayList<>();
            NativeInkView input = new NativeInkView(view.getContext(), events::add);
            new FrameLayout(view.getContext()).addView(input);
            input.layout(0,0,600,200);
            input.configure("pen",true,0,0,1,20,1,1,"#ff0000",false,36,
                java.util.Collections.emptyList(),null,0,"pen",true,60,null);
            input.setRetainedScene(() -> view,true);
            view.setInput(input);
            for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
                MotionEvent event = MotionEvent.obtain(100,101,action,100,60,0);
                try { assertTrue(input.onTouchEvent(event)); } finally { event.recycle(); }
            }
            String id = events.get(events.size()-1).optString("id");
            input.acknowledge(id,id,true);
            Bitmap before = pixels(view);
            assertTrue(Color.alpha(before.getPixel(100,60)) > 0);
            before.recycle();
            NativeScene.Frame frame = new NativeScene.Frame();
            frame.removed.add(id);
            view.apply(frame);
            Bitmap after = pixels(view);
            assertEquals(0,after.getPixel(100,60));
            after.recycle();
        });
    }
    @Test public void firstCanonicalFrameReplaysAnEraseThatStartedBeforeBootstrap()throws Exception{
        NativeScene scene=new NativeScene();
        NativeScene.Frame first=scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,-1)),true),1,1,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.erase("early",250,20,270,100,24,28);view.apply(first);
            Bitmap output=pixels(view);try{assertEquals(0,Color.alpha(output.getPixel(256,60)));assertEquals(128,Color.alpha(output.getPixel(100,60)));}finally{output.recycle();}
        });
    }
    @Test public void actualStrokeWidthAndBrushGeometryReachNeighbouringTiles()throws Exception{
        JSONObject node=ink("wide","a0","M250 20 L250 180","#ff0000",true,-1).put("bounds",new JSONArray("[250,20,250,180]")).put("strokeWidth",40);
        NativeScene scene=new NativeScene();NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(node),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);Bitmap output=pixels(view);
            try{assertEquals(128,Color.alpha(output.getPixel(260,60)));assertEquals(128,Color.alpha(output.getPixel(240,60)));}finally{output.recycle();}
        });
    }

    @Test public void liftedPreviewErasesWithoutAnyJavascriptAndCancellationRestoresIt(){
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            android.content.Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
            NativeInkView input=new NativeInkView(context,event->{});FrameLayout parent=new FrameLayout(context);parent.addView(input);input.layout(0,0,600,200);
            input.configure("pending",true,0,0,1,20,1,.5f,"#ff0000",false,36,java.util.Collections.emptyList(),null,0,"pen",true,60,null);
            long down=android.os.SystemClock.uptimeMillis();
            for(int action:new int[]{android.view.MotionEvent.ACTION_DOWN,android.view.MotionEvent.ACTION_MOVE,android.view.MotionEvent.ACTION_UP}){
                android.view.MotionEvent event=android.view.MotionEvent.obtain(down,down+action,action,action==0?20:580,60,0);
                try{assertTrue(input.onTouchEvent(event));}finally{event.recycle();}
            }
            // A separate device can erase without replacing this pending pen contact.
            input.configure("pending",true,0,0,1,20,1,.5f,"#ff0000",false,36,java.util.Collections.emptyList(),null,0,"erase",true,60,null);
            android.view.MotionEvent erase=android.view.MotionEvent.obtain(down+10,down+10,android.view.MotionEvent.ACTION_DOWN,256,60,0);
            try{assertTrue(input.onTouchEvent(erase));}finally{erase.recycle();}
            android.view.MotionEvent move=android.view.MotionEvent.obtain(down+10,down+11,android.view.MotionEvent.ACTION_MOVE,500,160,0);
            try{assertTrue(input.onTouchEvent(move));}finally{move.recycle();}
            Bitmap cut=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);input.paintCanvas(new Canvas(cut));
            assertEquals("Pending ink disappears before any JavaScript acknowledgement",0,Color.alpha(cut.getPixel(256,60)));
            assertEquals(128,Color.alpha(cut.getPixel(100,60)));
            android.view.MotionEvent cancel=android.view.MotionEvent.obtain(down+10,down+11,android.view.MotionEvent.ACTION_CANCEL,256,60,0);
            try{assertTrue(input.onTouchEvent(cancel));}finally{cancel.recycle();}
            Bitmap restored=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);input.paintCanvas(new Canvas(restored));
            try{assertEquals(128,Color.alpha(restored.getPixel(256,60)));assertEquals(128,Color.alpha(restored.getPixel(100,60)));}finally{cut.recycle();restored.recycle();}
        });
    }

    @Test public void delayedPenHandoffKeepsTheActualSweptPixelsAfterToolChange() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            try {
                NativeScene worker = new NativeScene();
                NativeSceneView view = surface();
                view.apply(worker.synchronize(update(new JSONArray(),true),1,0,java.util.Collections.emptyList()));
                java.util.List<com.getcapacitor.JSObject> events = new java.util.ArrayList<>();
                NativeInkView input = new NativeInkView(view.getContext(),events::add);
                new FrameLayout(view.getContext()).addView(input);
                input.layout(0,0,600,200);
                input.setRetainedScene(() -> view,true);
                view.setInput(input);
                input.configure("pen",true,0,0,1,20,1,.5f,"#ff0000",false,36,
                    java.util.Collections.emptyList(),null,0,"pen",true,60,null);
                long down = android.os.SystemClock.uptimeMillis();
                float[][] line = {{20.25f,61.5f},{160.5f,76.25f},{258.75f,52.5f},{405.25f,92.5f}};
                for (int i=0;i<line.length;i++) {
                    int action=i==0?android.view.MotionEvent.ACTION_DOWN:i==line.length-1?
                        android.view.MotionEvent.ACTION_UP:android.view.MotionEvent.ACTION_MOVE;
                    android.view.MotionEvent e=android.view.MotionEvent.obtain(down,down+i,action,line[i][0],line[i][1],0);
                    try {input.onTouchEvent(e);} finally {e.recycle();}
                }
                String id=events.get(events.size()-1).getString("id");
                input.configure("eraser",true,0,0,1,20,1,.5f,"#ff0000",false,36,
                    java.util.Collections.emptyList(),null,0,"erase",true,60,null);
                android.view.MotionEvent wipe=android.view.MotionEvent.obtain(down+10,down+10,android.view.MotionEvent.ACTION_DOWN,256,65,0);
                android.view.MotionEvent lift=android.view.MotionEvent.obtain(down+10,down+11,android.view.MotionEvent.ACTION_UP,256,65,0);
                try {input.onTouchEvent(wipe);input.onTouchEvent(lift);} finally {wipe.recycle();lift.recycle();}
                Bitmap pending=pixels(view);
                assertEquals(0,pending.getPixel(256,65));
                assertTrue(Color.alpha(pending.getPixel(100,69))>0);
                JSONObject node=ink(id,"a0","","#ff0000",true,-1).put("inkBirth",0)
                    .put("strokePoints",packed(20.25f,61.5f,160.5f,76.25f,258.75f,52.5f,405.25f,92.5f));
                view.apply(worker.synchronize(update(new JSONArray().put(node),false),1,view.sequence(),
                    java.util.Collections.emptyList(), java.util.Collections.singletonMap(id,input.finishedMasks(id))));
                Bitmap installed=pixels(view);
                try { assertTrue("Delayed installation changes no edge or erased pixel",pending.sameAs(installed)); }
                finally {pending.recycle();installed.recycle();}
            } catch (Exception error) { throw new AssertionError(error); }
        });
    }
    @Test public void smallTranslucentMasksDoNotRepaintEarlierStrokes() throws Exception {
        JSONArray nodes = new JSONArray()
            .put(ink("red", "a0", "M10 40 L120 40", "#ff0000", true, -1))
            .put(ink("blue", "a1", "M170 40 L280 40", "#0000ff", true, -1))
            .put(ink("green", "a2", "M10 140 L120 140", "#00ff00", true, -1));
        NativeScene.Frame frame = new NativeScene().synchronize(update(nodes, true),
            1, 0, java.util.Collections.emptyList());
        Bitmap first = frame.tiles.get(NativeScene.key(0, 0)).pixels();
        Bitmap second = frame.tiles.get(NativeScene.key(1, 0)).pixels();
        assertEquals(0x80ff0000, first.getPixel(50, 40));
        assertEquals(0x800000ff, first.getPixel(255, 40));
        assertEquals(0x800000ff, second.getPixel(0, 40));
        assertEquals(0x8000ff00, first.getPixel(50, 140));
        assertEquals(0, first.getPixel(50, 100));
    }

    @Test public void retainedSubpixelPathKeepsExactTurnsAndReturnStrokes() throws Exception {
        JSONObject stroke = ink("turn","a0","","#ff0000",true,-1).put("strokeWidth",4)
            .put("inkUnit",1).put("strokePoints",packed(10,20,120,20,120,130,120,60));
        NativeScene.Frame frame = new NativeScene().synchronize(update(new JSONArray().put(stroke),true),
            1,0,java.util.Collections.emptyList());
        Bitmap tile = frame.tiles.get(NativeScene.key(0,0)).pixels();
        assertTrue(Color.alpha(tile.getPixel(120,20)) > 0);
        assertTrue(Color.alpha(tile.getPixel(120,130)) > 0);
        assertEquals(0, tile.getPixel(106,34));
    }

    @Test public void selectionPixelsMoveNativelyBeforeAnyJavascriptAndCancelRestoresThem()throws Exception{
        NativeScene scene=new NativeScene();
        JSONObject selected=ink("selected","a0","M30 60 L130 60","#ff0000",true,-1).put("bounds",new JSONArray("[20,40,140,80]"));
        NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(selected),true).put("selectionIds",new JSONArray().put("selected")).put("selectionKey","selected").put("selectionBounds",new JSONArray("[20,40,140,80]")),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);assertTrue(view.canTransform("selected"));assertFalse(view.canTransform("another"));
            view.transformSelection("move",1,200,0,20,40);
            Bitmap moved=pixels(view);try{assertEquals(0,Color.alpha(moved.getPixel(60,60)));assertEquals(128,Color.alpha(moved.getPixel(260,60)));}finally{moved.recycle();}
            view.transformSelection("move",2,220,0,20,40);
            Bitmap clipped=Bitmap.createBitmap(600,200,Bitmap.Config.ARGB_8888);
            try {
                Canvas target=new Canvas(clipped);
                target.clipRect(300,70,340,90);
                view.paintCanvas(target);
                assertEquals(128,Color.alpha(clipped.getPixel(320,80)));
                assertEquals(0,clipped.getPixel(295,80));
            } finally { clipped.recycle(); }
            view.cancelSelection("move");Bitmap restored=pixels(view);try{assertEquals(128,Color.alpha(restored.getPixel(60,60)));assertEquals(0,Color.alpha(restored.getPixel(260,60)));}finally{restored.recycle();}
        });
    }

    @Test public void firstEraserContactClearsTheVisibleSelectedTileAndCancelRestoresIt() throws Exception {
        NativeScene worker = new NativeScene();
        JSONObject unlocked = ink("chosen", "a0", "M20 60 L580 60", "#ff0000", true, 0);
        JSONObject locked = ink("locked", "a1", "M20 75 L580 75", "#0000ff", false, 0);
        NativeScene.Frame frame = worker.synchronize(update(new JSONArray().put(unlocked).put(locked), true)
            .put("selectionIds", new JSONArray().put("chosen"))
            .put("selectionBounds", new JSONArray("[20,40,580,80]")), 1, 0, java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            view.apply(frame);
            Bitmap before = pixels(view);
            view.erase("first", 100, 60, 100, 60, 30, 40);
            Bitmap erased = pixels(view);
            try {
                assertTrue(Color.alpha(before.getPixel(100, 60)) > 0);
                assertEquals("Clear selected ink before the WebView can clear selection", 0, erased.getPixel(100, 60));
                assertEquals("The locked stroke stays visible", before.getPixel(100, 75), erased.getPixel(100, 75));
                view.cancelErase("first");
                Bitmap cancelled = pixels(view);
                try { assertTrue(before.sameAs(cancelled)); } finally { cancelled.recycle(); }
            } finally { before.recycle(); erased.recycle(); }
        });
    }

    @Test public void toolbarReconfigurationDoesNotInterruptTheOwnedSurfaceEraser() throws Exception {
        NativeScene worker = new NativeScene();
        NativeScene.Frame frame = worker.synchronize(
            update(new JSONArray().put(ink("ink", "a0", "M20 60 L580 60", "#ff0000", true, 0)), true),
            1, 0, java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            java.util.List<com.getcapacitor.JSObject> events = new java.util.ArrayList<>();
            NativeInkView input = new NativeInkView(view.getContext(), events::add);
            new FrameLayout(view.getContext()).addView(input);
            input.layout(0,0,600,200);
            view.apply(frame);
            view.setInput(input);
            input.setInputSpace("board");
            input.setRetainedScene(() -> view, true);
            input.configure("erase",true,0,0,1,4,1,1,"#000000",false,36,
                java.util.Collections.emptyList(),null,0,"erase",true,30,null);
            MotionEvent down = MotionEvent.obtain(10,10,MotionEvent.ACTION_DOWN,80,60,0);
            try { assertTrue(input.onTouchEvent(down)); } finally { down.recycle(); }
            input.setRetainedScene(() -> view, false);
            input.configure("toolbar",false,0,0,1,4,1,1,"#000000",false,36,
                java.util.Collections.emptyList(),null,0,"pen",true,60,null);
            MotionEvent up = MotionEvent.obtain(10,20,MotionEvent.ACTION_UP,400,60,0);
            try { assertTrue(input.onTouchEvent(up)); } finally { up.recycle(); }
            Bitmap erased = pixels(view);
            try {
                assertEquals(0, erased.getPixel(250,60));
                assertTrue(Color.alpha(erased.getPixel(500,60)) > 0);
                assertEquals(2, events.size());
                assertEquals("end", events.get(1).optString("phase"));
                assertEquals("erase", events.get(1).optString("token"));
            } finally { erased.recycle(); }
        });
    }

    @Test public void unchangedLargeSelectionDoesNotReplayItsVectorsForAnAcknowledgement() throws Exception {
        NativeScene scene=new NativeScene();JSONArray nodes=new JSONArray();
        for(int i=0;i<100;i++)nodes.put(ink("stroke"+i,"a"+String.format(java.util.Locale.ROOT,"%04d",i),"M20 60 L580 60","#ff0000",true,-1));
        JSONArray ids=new JSONArray();for(int i=0;i<100;i++)ids.put("stroke"+i);
        JSONObject first=update(nodes,true).put("selectionIds",ids).put("selectionBounds",new JSONArray("[0,0,600,200]"));
        NativeScene.Frame selected=scene.synchronize(first,1,0,java.util.Collections.emptyList());
        NativeScene.Frame acknowledgement=scene.synchronize(update(new JSONArray(),false).put("selectionIds",ids).put("selectionBounds",new JSONArray("[0,0,600,200]")).put("eraseThrough",1),1,1,java.util.Collections.emptyList());
        assertEquals("No unchanged selected vector is rasterized again",0,acknowledgement.rasterizedNodes);
        assertFalse(selected.selected.isEmpty());
        for(Long cell:selected.selected.keySet()){
            assertSame(selected.selected.get(cell),acknowledgement.selected.get(cell));
            assertSame(selected.selectedIdle.get(cell),acknowledgement.selectedIdle.get(cell));
        }
    }
    @Test public void pendingEraseKeepsOnlyBackupsOfTheCurrentlyInstalledTileParts() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try {
                NativeScene scene=new NativeScene();NativeSceneView view=surface();
                view.apply(scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,0)),true),1,0,java.util.Collections.emptyList()));
                view.erase("slow-js",90,60,110,60,30,30);
                java.lang.reflect.Field field=NativeSceneView.class.getDeclaredField("backups");field.setAccessible(true);
                for(int i=0;i<40;i++){
                    view.apply(scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,0)),false),1,0,java.util.Collections.emptyList()));
                    pixels(view).recycle();
                    java.util.Map<?,?> gestures=(java.util.Map<?,?>)field.get(view);
                    assertEquals("Obsolete worker frames must not retain bitmap generations",1,((java.util.Map<?,?>)gestures.get("slow-js")).size());
                }
                Bitmap erased=pixels(view);assertEquals(0,Color.alpha(erased.getPixel(100,60)));erased.recycle();
                view.cancelErase("slow-js");Bitmap restored=pixels(view);assertEquals(128,Color.alpha(restored.getPixel(100,60)));restored.recycle();
            } catch(Exception error){throw new AssertionError(error);}
        });
    }
    @Test public void cancellingAnEarlierEraserDoesNotResurrectALaterPendingErasure() throws Exception {
        NativeScene scene=new NativeScene();NativeScene.Frame frame=scene.synchronize(update(new JSONArray().put(ink("ink","a0","M20 60 L580 60","#ff0000",true,0)),true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            NativeSceneView view=surface();view.apply(frame);
            view.erase("earlier",90,60,110,60,30,30);view.erase("later",170,60,190,60,30,30);
            view.cancelErase("earlier");Bitmap output=pixels(view);
            assertEquals(128,Color.alpha(output.getPixel(100,60)));assertEquals(0,Color.alpha(output.getPixel(180,60)));output.recycle();
            view.cancelErase("later");Bitmap restored=pixels(view);assertEquals(128,Color.alpha(restored.getPixel(180,60)));restored.recycle();
        });
    }

    @Test public void newInkAcrossAnErasedTileMatchesFreshPixels() throws Exception {
        NativeScene scene = new NativeScene();
        JSONObject old = ink("old", "a0", "M20 55 L115 55", "#ff0000", true, -1);
        NativeScene.Frame first = scene.synchronize(update(new JSONArray().put(old), true), 1, 0, java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            try {
                NativeSceneView view = surface();
                view.apply(first);
                long through = view.erase("wipe", 80, 60, 80, 60, 160, 120);
                Bitmap erased = pixels(view);
                assertEquals(0, erased.getPixel(68, 55));
                erased.recycle();
                JSONObject fresh = ink("new", "a1", "M22.5 32.25 Q80 92.5 132 55", "#315cad", true, -1);
                JSONObject delta = update(new JSONArray().put(fresh), false)
                    .put("removals", new JSONArray().put("old"))
                    .put("erasureRemovals", new JSONArray().put("old")).put("eraseThrough", through);
                NativeScene.Frame mixed = scene.synchronize(delta, 1, through, view.erasureSamples(through));
                view.apply(mixed);
                NativeScene cleanScene = new NativeScene();
                NativeSceneView cleanView = surface();
                cleanView.apply(cleanScene.synchronize(update(new JSONArray().put(fresh), true), 1, 0, java.util.Collections.emptyList()));
                Bitmap actual = pixels(view), expected = pixels(cleanView);
                try {
                    assertTrue("All pixels, including the translucent edges, must match a fresh board", expected.sameAs(actual));
                } finally { actual.recycle(); expected.recycle(); }
            } catch (Exception error) { throw new AssertionError(error); }
        });
    }

    @Test public void denseErasureConfirmationClearsOnlySweptTilesWithoutReplayingUnchangedInk() throws Exception {
        NativeScene scene=new NativeScene();JSONArray nodes=new JSONArray();
        nodes.put(ink("source","a0000","M20 60 L580 60","#ff0000",true,0));
        for(int i=1;i<=20000;i++)nodes.put(ink("dense"+i,"a"+String.format(java.util.Locale.ROOT,"%04d",i),"M20 160 L580 160","#ff0000",true,0));
        NativeScene.Frame first=scene.synchronize(update(nodes,true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try {
                NativeSceneView view=surface();view.apply(first);
                long through=view.erase("erase",100,60,100,60,60,40);
                JSONArray survivors=new JSONArray().put(ink("left","a0000","M20 60 L60 60","#ff0000",true,through)).put(ink("right","a0001","M140 60 L580 60","#ff0000",true,through));
                JSONObject delta=update(survivors,false).put("removals",new JSONArray().put("source")).put("erasureRemovals",new JSONArray().put("source")).put("eraseThrough",through);
                NativeScene.Frame erased=scene.synchronize(delta,1,through,view.erasureSamples(through));
                assertEquals("No dense old vectors are replayed to confirm the same native sweep",0,erased.rasterizedNodes);
                assertEquals("Only the tile under the real eraser is copied/uploaded",1,erased.tiles.size());
                view.apply(erased);Bitmap output=pixels(view);
                assertEquals(0,Color.alpha(output.getPixel(100,60)));assertEquals(128,Color.alpha(output.getPixel(400,60)));
                assertTrue(Color.alpha(output.getPixel(400,160))>0);output.recycle();
                assertFalse(view.contains("source"));assertTrue(view.contains("left"));assertTrue(view.contains("right"));
                NativeScene.Frame selected=scene.synchronize(update(new JSONArray(),false).put("selectionIds",new JSONArray().put("left")).put("selectionBounds",new JSONArray("[20,50,60,70]")),1,through,java.util.Collections.emptyList());
                assertFalse("Selection uses updated canonical fragments, not erased source IDs",selected.selected.isEmpty());
            } catch(Exception error){throw new AssertionError(error);}
        });
    }
    @Test public void aConcurrentExternalDeletionIsNeverMistakenForAnEraserRasterDelta() throws Exception {
        NativeScene scene=new NativeScene();JSONArray nodes=new JSONArray().put(ink("source","a0","M20 60 L580 60","#ff0000",true,0)).put(ink("external","a1","M20 140 L580 140","#0000ff",true,0));
        NativeScene.Frame first=scene.synchronize(update(nodes,true),1,0,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try {
                NativeSceneView view=surface();view.apply(first);long through=view.erase("erase",100,60,100,60,60,40);
                JSONObject delta=update(new JSONArray().put(ink("piece","a0","M140 60 L580 60","#ff0000",true,through)),false).put("removals",new JSONArray().put("source").put("external")).put("erasureRemovals",new JSONArray().put("source")).put("eraseThrough",through);
                NativeScene.Frame changed=scene.synchronize(delta,1,through,view.erasureSamples(through));
                assertTrue("A normal deletion requires canonical reconstruction",changed.rasterizedNodes>0);
                view.apply(changed);Bitmap output=pixels(view);assertEquals(0,Color.alpha(output.getPixel(400,140)));assertEquals(128,Color.alpha(output.getPixel(400,60)));output.recycle();
            } catch(Exception error){throw new AssertionError(error);}
        });
    }

    @Test public void eraserCrossingATileSeamUsesOnePositionPerFrame() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view = surface();
            NativeInkView input = new NativeInkView(view.getContext(), event -> {});
            new FrameLayout(view.getContext()).addView(input);
            input.layout(0, 0, 600, 200);
            input.configure("erase", true, 0, 0, 1, 4, 1, 1, "#000000", false, 36,
                java.util.Collections.emptyList(), null, 0, "erase", true, 60, null);
            input.setRetainedScene(() -> view, true);
            input.setDisplay(view);
            view.setInput(input);
            MotionEvent down = MotionEvent.obtain(100, 100, MotionEvent.ACTION_DOWN, 256, 60, 0);
            MotionEvent move = MotionEvent.obtain(100, 110, MotionEvent.ACTION_MOVE, 430, 60, 0);
            try {
                assertTrue(input.onTouchEvent(down));
                Bitmap expected = pixels(view);
                Bitmap split = Bitmap.createBitmap(600, 200, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(split);
                assertNull(view.beginFrame());
                canvas.save();
                canvas.clipRect(0, 0, 256, 200);
                view.paintFrame(canvas);
                canvas.restore();
                assertTrue(input.onTouchEvent(move));
                canvas.save();
                canvas.clipRect(256, 0, 600, 200);
                view.paintFrame(canvas);
                canvas.restore();
                assertTrue(expected.sameAs(split));
                assertNull(view.beginFrame());
                view.paintFrame(canvas);
                assertFalse(expected.sameAs(split));
                assertTrue(pixels(view).sameAs(split));
            } finally {
                down.recycle();
                move.recycle();
            }
        });
    }

    @Test public void stationaryEraserUpInvalidatesTheCursorBeforeJavascriptReplies() throws Exception {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->{
            try {
                NativeSceneView view=surface();java.util.List<com.getcapacitor.JSObject> events=new java.util.ArrayList<>();
                NativeInkView input=new NativeInkView(view.getContext(),events::add);
                new FrameLayout(view.getContext()).addView(input);input.layout(0,0,600,200);
                input.configure("erase",true,0,0,1,4,1,1,"#000000",false,36,java.util.Collections.emptyList(),null,0,"erase",true,60,null);
                input.setRetainedScene(()->view,true);input.setDisplay(view);view.setInput(input);
                android.view.MotionEvent down=android.view.MotionEvent.obtain(100,100,android.view.MotionEvent.ACTION_DOWN,100,60,0);
                try{assertTrue(input.onTouchEvent(down));}finally{down.recycle();}
                Bitmap cursor=pixels(view);boolean visible=false;
                for(int y=25;y<95&&!visible;y++)for(int x=65;x<135;x++)if(Color.alpha(cursor.getPixel(x,y))>0){visible=true;break;}
                assertTrue("The actual native eraser cursor has been drawn",visible);cursor.recycle();
                android.view.MotionEvent up=android.view.MotionEvent.obtain(100,101,android.view.MotionEvent.ACTION_UP,100,60,0);
                try{assertTrue(input.onTouchEvent(up));}finally{up.recycle();}
                Bitmap after=pixels(view);for(int y=25;y<95;y++)for(int x=65;x<135;x++)assertEquals(0,Color.alpha(after.getPixel(x,y)));after.recycle();
                assertEquals("No JavaScript acknowledgement was required",2,events.size());
            }catch(Exception error){throw new AssertionError(error);}
        });
    }


    @Test public void pendingEraseSurvivesSamePageRepaintAndPanButNotPageReplacement() throws Exception {
        NativeScene scene = new NativeScene();
        JSONObject ink = ink("old","a0","M20 60 L580 60","#ff0000",true,-1);
        JSONArray content = new JSONArray().put(ink);
        NativeScene.Frame first = scene.synchronize(update(content,true),1,0,java.util.Collections.emptyList());
        NativeScene.Frame resend = scene.synchronize(update(content,false),1,1,java.util.Collections.emptyList());
        NativeScene.Frame moved = scene.synchronize(update(content,false).put("scrollX",50),1,1,java.util.Collections.emptyList());
        NativeScene.Frame other = scene.synchronize(update(content,true),1,1,java.util.Collections.emptyList());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            NativeSceneView view=surface();
            view.apply(first);
            view.erase("lifted",250,20,270,100,24,28);
            view.finishErase("lifted");
            view.apply(resend);
            Bitmap same=pixels(view);
            assertEquals(0,Color.alpha(same.getPixel(256,60)));
            view.apply(moved);
            Bitmap pan=pixels(view);
            assertEquals(0,Color.alpha(pan.getPixel(306,60)));
            assertEquals(128,Color.alpha(pan.getPixel(256,60)));
            view.apply(other);
            Bitmap page=pixels(view);
            assertEquals(128,Color.alpha(page.getPixel(256,60)));
            same.recycle(); pan.recycle(); page.recycle();
        });
    }
}
