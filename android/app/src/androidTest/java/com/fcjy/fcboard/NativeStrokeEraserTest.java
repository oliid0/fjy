package com.fcjy.fcboard;

import android.util.Base64;
import java.nio.ByteBuffer;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Real Java worker kernel: sparse fast sweeps, brush support and retained state. */
@RunWith(AndroidJUnit4.class)
public class NativeStrokeEraserTest {
    private static JSONArray decode(JSONObject result) throws Exception {
        ByteBuffer data = ByteBuffer.wrap(Base64.decode(result.getString("pieces"), Base64.NO_WRAP));
        JSONArray pieces = new JSONArray();
        while (data.hasRemaining()) {
            int count = data.getInt();
            JSONArray piece = new JSONArray();
            for (int point = 0; point < count; point++) {
                JSONArray sample = new JSONArray();
                for (int axis = 0; axis < 5; axis++) sample.put(data.getDouble());
                piece.put(sample);
            }
            pieces.put(piece);
        }
        return pieces;
    }

    private static JSONArray erase(NativeStrokeEraser kernel, JSONArray path, double width, double height) throws Exception {
        ByteBuffer data = ByteBuffer.allocate(path.length() * 16);
        for (int i = 0; i < path.length(); i++) {
            JSONArray point = path.getJSONArray(i);
            data.putDouble(point.getDouble(0)).putDouble(point.getDouble(1));
        }
        return kernel.erase(Base64.encodeToString(data.array(), Base64.NO_WRAP), width, height);
    }

    @Test public void aSweepCutsOnlyThePrefixAndKeepsLaterInkAtTheSameCoordinates() throws Exception {
        JSONObject ink=stroke("live",0,false).put("samples",new JSONArray("[[0,0,0.2,0,0,0],[100,0,0.5,100,0,1],[0,0,0.8,200,0,2]]"));
        JSONObject cut=new JSONObject().put("at",1).put("path",new JSONArray("[[50,-30],[50,30]]")).put("width",10).put("height",12);
        JSONArray pieces=decode(new NativeStrokeEraser().clip(ink,new JSONArray().put(cut)));
        assertEquals(2,pieces.length());assertEquals(43,pieces.getJSONArray(0).getJSONArray(1).getDouble(0),1e-9);
        JSONArray later=pieces.getJSONArray(1);assertEquals(57,later.getJSONArray(0).getDouble(0),1e-9);
        assertEquals("Later return stroke survives the same swept coordinates",0,later.getJSONArray(later.length()-1).getDouble(0),1e-9);
        assertEquals(200,later.getJSONArray(later.length()-1).getDouble(3),1e-9);
    }
    @Test public void orderedPackedCutsKeepTheReturnStrokeAndRemoveTheStartingDot() throws Exception {
        ByteBuffer samples = ByteBuffer.allocate(3 * 40);
        ByteBuffer sources = ByteBuffer.allocate(3 * 4);
        for (int i = 0; i < 3; i++) {
            samples.putDouble(i == 1 ? 100 : 0).putDouble(0).putDouble(.2 + i * .3).putDouble(i * 100).putDouble(0);
            sources.putInt(i * 2);
        }
        JSONObject ink = stroke("live",0,false)
            .put("samplesBinary", Base64.encodeToString(samples.array(), Base64.NO_WRAP))
            .put("sourcesBinary", Base64.encodeToString(sources.array(), Base64.NO_WRAP));
        ink.remove("samples");
        JSONObject first = new JSONObject().put("at",2).put("path",new JSONArray("[[0,0],[0,0]]")).put("width",10).put("height",12);
        JSONObject second = new JSONObject().put("at",4).put("path",new JSONArray("[[100,0],[100,0]]")).put("width",20).put("height",12);
        JSONArray pieces = decode(new NativeStrokeEraser().clip(ink, new JSONArray().put(first).put(second)));
        assertEquals(2,pieces.length());
        assertEquals(7,pieces.getJSONArray(0).getJSONArray(0).getDouble(0),1e-9);
        assertEquals(88,pieces.getJSONArray(0).getJSONArray(1).getDouble(0),1e-9);
        assertEquals(88,pieces.getJSONArray(1).getJSONArray(0).getDouble(0),1e-9);
        assertEquals(0,pieces.getJSONArray(1).getJSONArray(1).getDouble(0),1e-9);
    }

    private static JSONObject stroke(String id, double y, boolean brush) throws Exception {
        return new JSONObject().put("id",id).put("cap",brush?0:4).put("brush",brush).put("brushAngle",0)
            .put("nibOutline",new JSONArray()).put("samples",new JSONArray("[[0,"+y+",0.2,10,10],[100,"+y+",0.8,110,10]]"));
    }
    @Test public void sparseStrokeCutsPreservePressureAndDashPhase() throws Exception {
        NativeStrokeEraser kernel=new NativeStrokeEraser();
        kernel.synchronize(new JSONArray().put(stroke("ink",0,false)),new JSONArray());
        JSONObject patch=erase(kernel,new JSONArray("[[50,-30],[50,30]]"),10,12).getJSONObject(0);
        JSONArray pieces=decode(patch); assertEquals(2,pieces.length());
        JSONArray end=pieces.getJSONArray(0).getJSONArray(1),start=pieces.getJSONArray(1).getJSONArray(0);
        assertEquals(43,end.getDouble(0),1e-9); assertEquals(57,start.getDouble(0),1e-9);
        assertEquals(.458,end.getDouble(2),1e-9); assertEquals(67,start.getDouble(3),1e-9);
        assertEquals("An already erased gap produces no patch",0,erase(kernel,new JSONArray("[[50,0],[50,0]]"),4,4).length());
    }
    @Test public void brushFootprintUsesRotatedTwoToOneEllipse() throws Exception {
        for(boolean rotated:new boolean[]{false,true}) {
            NativeStrokeEraser kernel=new NativeStrokeEraser(); JSONObject brush=stroke("brush",0,true);
            if(rotated) brush.put("brushAngle",Math.PI/2);
            kernel.synchronize(new JSONArray().put(brush),new JSONArray());
            JSONArray pieces=decode(erase(kernel,new JSONArray("[[50,0],[50,0]]"),10,12).getJSONObject(0));
            assertEquals(rotated?42.5:40,pieces.getJSONArray(0).getJSONArray(1).getDouble(0),1e-8);
            assertEquals(rotated?57.5:60,pieces.getJSONArray(1).getJSONArray(0).getDouble(0),1e-8);
        }
    }
    @Test public void retainedSceneHandlesSequentialSweepsResynchronizationAndRemoval() throws Exception {
        NativeStrokeEraser kernel=new NativeStrokeEraser(); JSONArray scene=new JSONArray();
        scene.put(stroke("near",0,false));
        for(int i=1;i<=2000;i++) scene.put(stroke("far"+i,1000+i*20,false));
        kernel.synchronize(scene,new JSONArray());
        JSONArray patches=erase(kernel,new JSONArray("[[30,0],[30,0],[70,0]]"),10,12);
        assertEquals(1,patches.length()); assertEquals("near",patches.getJSONObject(0).getString("id"));
        assertEquals(23,decode(patches.getJSONObject(0)).getJSONArray(0).getJSONArray(1).getDouble(0),1e-9);
        kernel.synchronize(new JSONArray().put(stroke("near",0,false)),new JSONArray());
        assertEquals(1,erase(kernel,new JSONArray("[[30,0],[30,0]]"),10,12).length());
        kernel.synchronize(new JSONArray(),new JSONArray().put("near"));
        assertEquals(0,erase(kernel,new JSONArray("[[30,0],[30,0]]"),10,12).length());
    }
    @Test public void repeatedCellsStillCheckEachSweepAndFollowTheNextCell() throws Exception {
        NativeStrokeEraser kernel = new NativeStrokeEraser();
        kernel.synchronize(new JSONArray().put(stroke("first",80,false)).put(stroke("second",350,false))
            .put(stroke("miss",170,false)),new JSONArray());
        JSONArray cuts = erase(kernel,new JSONArray("[[50,30],[50,40],[50,85],[140,85],[140,350],[50,350]]"),10,12);
        assertEquals(2,cuts.length());
        assertEquals("first",cuts.getJSONObject(0).getString("id"));
        assertEquals("second",cuts.getJSONObject(1).getString("id"));
        assertEquals("miss",erase(kernel,new JSONArray("[[60,160],[60,180]]"),10,12).getJSONObject(0).getString("id"));
    }

    @Test public void oneBatchedSweepMatchesSeparateCutsForCrossingInkAndBrushes() throws Exception {
        for(boolean brush:new boolean[]{false,true}){
            JSONObject ink=stroke("ink",0,brush).put("brushAngle",.7).put("samples",new JSONArray("[[0,0,0.2,10,10],[200,0,0.5,210,20],[0,0,0.8,410,10]]"));
            NativeStrokeEraser batched=new NativeStrokeEraser(),separate=new NativeStrokeEraser();
            batched.synchronize(new JSONArray().put(ink),new JSONArray());separate.synchronize(new JSONArray().put(ink),new JSONArray());
            JSONArray points=new JSONArray("[[30,0],[30,0],[30,80],[160,80],[160,0],[160,0]]");
            JSONArray actual=decode(erase(batched,points,10,12).getJSONObject(0)),expected=null;
            for(int i=1;i<points.length();i++){
                JSONArray patches=erase(separate,new JSONArray().put(points.getJSONArray(i-1)).put(points.getJSONArray(i)),10,12);
                if(patches.length()>0)expected=decode(patches.getJSONObject(0));
            }
            assertNotNull(expected);assertEquals(expected.length(),actual.length());
            for(int i=0;i<actual.length();i++){
                JSONArray a=actual.getJSONArray(i),b=expected.getJSONArray(i);assertEquals(b.length(),a.length());
                for(int j=0;j<a.length();j++)for(int k=0;k<5;k++)assertEquals(b.getJSONArray(j).getDouble(k),a.getJSONArray(j).getDouble(k),1e-8);
            }
        }
    }
    @Test public void aLargeEraserClearsDenseInkWithoutRecreatingFragmentsOnRepeatedSamples() throws Exception {
        NativeStrokeEraser kernel=new NativeStrokeEraser();JSONArray points=new JSONArray();
        for(int i=0;i<20000;i++)points.put(new JSONArray(new double[]{i%100,(i/100)%100,.5,i,10}));
        JSONObject ink=stroke("dense",0,true).put("samples",points);
        kernel.synchronize(new JSONArray().put(ink),new JSONArray());
        JSONArray sweep=new JSONArray();for(int i=0;i<128;i++)sweep.put(new JSONArray(new double[]{50,50}));
        JSONObject patch=erase(kernel,sweep,120,120).getJSONObject(0);
        assertEquals("The whole stroke is covered, including its brush footprint",0,decode(patch).length());
        assertEquals("No old ink or redundant patch returns on another sweep",0,erase(kernel,sweep,120,120).length());
    }


    @Test public void denseSurvivorsReferenceTheirOriginalInterior() throws Exception {
        ByteBuffer bytes=ByteBuffer.allocate(1000*40);
        for(int i=0;i<1000;i++) bytes.putDouble(i).putDouble(0).putDouble(.5).putDouble(i).putDouble(4);
        JSONObject ink=stroke("dense",0,false).put("samplesBinary",Base64.encodeToString(bytes.array(),Base64.NO_WRAP));
        NativeStrokeEraser kernel=new NativeStrokeEraser();
        kernel.synchronize(new JSONArray().put(ink),new JSONArray());
        JSONObject patch=erase(kernel,new JSONArray("[[500,-5],[500,5]]"),10,10).getJSONObject(0);
        ByteBuffer result=ByteBuffer.wrap(Base64.decode(patch.getString("pieces"),Base64.NO_WRAP));
        assertEquals(176,result.remaining());
        assertTrue(result.getInt() < -480);
        assertEquals(1,result.getInt());
        assertEquals(0,result.getDouble(),0);
        assertEquals(999,result.getDouble(136),0);
    }

    @Test public void binarySamplesGiveTheSameIntersectionsAsLegacyCoordinates() throws Exception {
        JSONObject data=stroke("binary",0,false);
        JSONArray points=data.getJSONArray("samples");
        ByteBuffer bytes=ByteBuffer.allocate(points.length()*40);
        for (int i=0;i<points.length();i++) for (int k=0;k<5;k++) bytes.putDouble(points.getJSONArray(i).getDouble(k));
        NativeStrokeEraser original=new NativeStrokeEraser(),packed=new NativeStrokeEraser();
        original.synchronize(new JSONArray().put(data),new JSONArray());
        data.remove("samples");
        data.put("samplesBinary",Base64.encodeToString(bytes.array(),Base64.NO_WRAP));
        packed.synchronize(new JSONArray().put(data),new JSONArray());
        JSONArray path=new JSONArray();
        for (int i=0;i<=140;i++) path.put(new JSONArray(new double[]{50,i-70}));
        assertEquals(erase(original,path,10,10).getJSONObject(0).getString("pieces"),
            erase(packed,path,10,10).getJSONObject(0).getString("pieces"));
    }
}
