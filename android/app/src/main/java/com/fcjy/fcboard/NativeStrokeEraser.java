package com.fcjy.fcboard;

import android.util.Base64;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Worker-confined port of eraser/stroke.ts swept rectangle and interpolating
 * clipping. Retains a spatial index so each historical sample tests nearby ink
 * rather than scanning every stroke in the board. No Android UI/Canvas calls. */
final class NativeStrokeEraser {
    private static final double CELL = 256;
    private static final class Node {
        final double x, y, pressure, distance, width;
        int source, sampleIndex = -1;
        Node(double x, double y, double pressure, double distance, double width) {
            this.x=x; this.y=y; this.pressure=pressure; this.distance=distance; this.width=width;
        }
        Node mix(Node b, double t) { Node node=new Node(x+(b.x-x)*t,y+(b.y-y)*t,pressure+(b.pressure-pressure)*t,distance+(b.distance-distance)*t,width+(b.width-width)*t);node.source=b.source;return node; }
    }
    private static final class Stroke {
        String id;
        double cap, cos, sin, aspect;
        boolean brush, nib;
        int nibSource;
        List<Node> outline;
        List<List<Node>> pieces = new ArrayList<>();
        final List<Long> cells = new ArrayList<>();
        double left, top, right, bottom;
    }
    private final Map<String, Stroke> strokes = new HashMap<>();
    private final Map<Long, Set<String>> grid = new HashMap<>();
    private final Set<String> large = new HashSet<>();
    private static List<Node> nodes(JSONArray input, boolean samples) throws JSONException {
        List<Node> result = new ArrayList<>();
        for (int i=0;i<input.length();i++) {
            JSONArray a=input.getJSONArray(i);
            double x=a.getDouble(0), y=a.getDouble(1), p=samples?a.getDouble(2):0, d=samples?a.getDouble(3):0, w=samples?a.getDouble(4):0;
            if (!Double.isFinite(x+y+p+d+w) || w<0) throw new IllegalArgumentException("Invalid native eraser geometry");
            Node node=new Node(x,y,p,d,w);node.source=samples?a.optInt(5,0):0;result.add(node);
        }
        return result;
    }
    private static List<Node> samples(JSONObject data) throws JSONException {
        if (!data.has("samplesBinary")) return nodes(data.getJSONArray("samples"), true);
        ByteBuffer bytes = ByteBuffer.wrap(Base64.decode(data.getString("samplesBinary"), Base64.NO_WRAP));
        ByteBuffer sources = data.has("sourcesBinary")
            ? ByteBuffer.wrap(Base64.decode(data.getString("sourcesBinary"), Base64.NO_WRAP)) : null;
        int stride = 5 * Double.BYTES;
        if (bytes.remaining() % stride != 0) throw new IllegalArgumentException("Invalid stroke record size");
        if (sources != null && sources.remaining() != bytes.remaining() / stride * Integer.BYTES)
            throw new IllegalArgumentException("Invalid ink source count");
        List<Node> points = new ArrayList<>(bytes.remaining() / stride);
        while (bytes.hasRemaining()) {
            Node point = new Node(bytes.getDouble(), bytes.getDouble(), bytes.getDouble(),
                bytes.getDouble(), bytes.getDouble());
            if (!Double.isFinite(point.x + point.y + point.pressure + point.distance + point.width)
                    || point.width < 0) throw new IllegalArgumentException("Invalid native eraser geometry");
            point.sampleIndex = points.size();
            if (sources != null) {
                point.source = sources.getInt();
                if (point.source < 0) throw new IllegalArgumentException("Invalid ink source");
            }
            points.add(point);
        }
        return points;
    }

    void synchronize(JSONArray updates, JSONArray removals) throws JSONException {
        for(int i=0;i<removals.length();i++) remove(removals.getString(i));
        for(int i=0;i<updates.length();i++) {
            JSONObject data=updates.getJSONObject(i); Stroke stroke=new Stroke();
            stroke.id=data.getString("id"); stroke.cap=data.getDouble("cap"); stroke.brush=data.getBoolean("brush");
            double angle=data.getDouble("brushAngle"); stroke.cos=Math.cos(angle); stroke.sin=Math.sin(angle);
            stroke.aspect = data.optDouble("brushAspect", .5) == 1 ? 1 : .5;
            stroke.outline=nodes(data.getJSONArray("nibOutline"),false); stroke.nib=!stroke.outline.isEmpty();
            stroke.nibSource=data.optInt("nibSource",0);
            List<Node> points=samples(data);
            if (stroke.id.isEmpty() || !Double.isFinite(stroke.cap+angle) || stroke.cap<0 || points.isEmpty()) throw new IllegalArgumentException("Invalid native eraser stroke");
            stroke.pieces.add(points); remove(stroke.id); strokes.put(stroke.id,stroke); index(stroke);
        }
    }
    private static long key(int col,int row) { return ((long)col<<32)|(row&0xffffffffL); }
    private void unindex(Stroke stroke) {
        large.remove(stroke.id);
        for(long cell:stroke.cells) {
            Set<String> bucket=grid.get(cell); if(bucket!=null) { bucket.remove(stroke.id); if(bucket.isEmpty()) grid.remove(cell); }
        }
        stroke.cells.clear();
    }
    private void remove(String id) { Stroke previous=strokes.remove(id); if(previous!=null) unindex(previous); }
    private void index(Stroke stroke) {
        stroke.left=stroke.top=Double.POSITIVE_INFINITY; stroke.right=stroke.bottom=Double.NEGATIVE_INFINITY;
        for(List<Node> piece:stroke.pieces) for(Node node:piece) {
            double radius=stroke.brush?node.width/2:stroke.cap/2;
            stroke.left=Math.min(stroke.left,node.x-radius); stroke.right=Math.max(stroke.right,node.x+radius);
            stroke.top=Math.min(stroke.top,node.y-radius); stroke.bottom=Math.max(stroke.bottom,node.y+radius);
        }
        if(stroke.nib) for(Node point:stroke.outline) {
            stroke.left=Math.min(stroke.left,point.x); stroke.right=Math.max(stroke.right,point.x);
            stroke.top=Math.min(stroke.top,point.y); stroke.bottom=Math.max(stroke.bottom,point.y);
        }
        if(!Double.isFinite(stroke.left+stroke.top+stroke.right+stroke.bottom)) return;
        int l=(int)Math.floor(stroke.left/CELL), t=(int)Math.floor(stroke.top/CELL), r=(int)Math.floor(stroke.right/CELL), b=(int)Math.floor(stroke.bottom/CELL);
        if((long)(r-l+1)*(b-t+1)>4096) { large.add(stroke.id); return; }
        for(int row=t;row<=b;row++) for(int col=l;col<=r;col++) {
            long cell=key(col,row); stroke.cells.add(cell); grid.computeIfAbsent(cell,unused->new HashSet<>()).add(stroke.id);
        }
    }
    // The index remains fixed throughout applySweep. Consecutive contact
    // samples usually cover the same cells, even on a curved eraser path.
    private final class Candidates {
        private final Set<String> ids = new HashSet<>();
        private int left, top, right = -1, bottom;

        Set<String> forSweep(Sweep sweep) {
            int l=(int)Math.floor(sweep.left/CELL), t=(int)Math.floor(sweep.top/CELL);
            int r=(int)Math.floor(sweep.right/CELL), d=(int)Math.floor(sweep.bottom/CELL);
            if (l == left && t == top && r == right && d == bottom) return ids;
            if ((long)r - l >= 4096 || (long)d - t >= 4096 ||
                    ((long)r - l + 1) * ((long)d - t + 1) > 4096) return strokes.keySet();
            left=l; top=t; right=r; bottom=d;
            ids.clear();
            ids.addAll(large);
            for (long row=t; row<=d; row++) for (long col=l; col<=r; col++) {
                Set<String> bucket=grid.get(key((int)col,(int)row));
                if (bucket != null) ids.addAll(bucket);
            }
            return ids;
        }
    }
    private static double cross(Node a,Node b,Node c) { return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x); }
    private static Node corner(double x,double y) { return new Node(x,y,0,0,0); }
    private static List<Node> area(Node a,Node b,double width,double height) {
        double l=Math.min(a.x,b.x)-width/2, r=Math.max(a.x,b.x)+width/2;
        double t=Math.min(a.y,b.y)-height/2, d=Math.max(a.y,b.y)+height/2;
        if (a.x==b.x || a.y==b.y)
            return Arrays.asList(corner(l,t),corner(r,t),corner(r,d),corner(l,d));
        if ((a.x<b.x)==(a.y<b.y))
            return Arrays.asList(corner(l,t),corner(l+width,t),corner(r,d-height),
                corner(r,d),corner(r-width,d),corner(l,t+height));
        return Arrays.asList(corner(r,t),corner(r,t+height),corner(l+width,d),
            corner(l,d),corner(l,d-height),corner(r-width,t));
    }
    private static double[] interval(Node a,Node b,List<Node> area,Stroke stroke) {
        double enter=0,exit=1;
        for(int i=0;i<area.size();i++) {
            Node p=area.get(i),q=area.get((i+1)%area.size()); double nx=p.y-q.y,ny=q.x-p.x;
            double support=stroke!=null&&stroke.brush?Math.hypot(nx*stroke.cos+ny*stroke.sin,(-nx*stroke.sin+ny*stroke.cos)*stroke.aspect)/2:0;
            double start=cross(p,q,a)+a.width*support,delta=cross(p,q,b)+b.width*support-start;
            if(Math.abs(delta)<1e-10) { if(start<0) return null; }
            else if(delta>0) enter=Math.max(enter,-start/delta); else exit=Math.min(exit,-start/delta);
            if(enter>exit) return null;
        }
        return new double[]{enter,exit};
    }
    private static boolean contains(List<Node> polygon,Node p) {
        int winding=0;
        for(int i=0;i<polygon.size();i++) { Node a=polygon.get(i),b=polygon.get((i+1)%polygon.size());
            if(a.y<=p.y&&b.y>p.y&&cross(a,b,p)>0) winding++; else if(a.y>p.y&&b.y<=p.y&&cross(a,b,p)<0) winding--;
        }
        return winding!=0;
    }
    private static final class Sweep {
        final Node from,to;
        final int through;
        final double width,height;
        final double left,top,right,bottom;
        final List<Node> area;
        final Map<Double,List<Node>> expanded = new HashMap<>();
        List<Node> forCap(double cap) {
            return cap == 0 ? area : expanded.computeIfAbsent(cap,
                radius -> area(from,to,width+radius,height+radius));
        }
        Sweep(Node from,Node to,double width,double height,int through){
            this.width=width;this.height=height;this.through=through;
            this.from=from;this.to=to;
            left=Math.min(from.x,to.x)-width/2;right=Math.max(from.x,to.x)+width/2;
            top=Math.min(from.y,to.y)-height/2;bottom=Math.max(from.y,to.y)+height/2;
            area=area(from,to,width,height);
        }
        boolean overlaps(double l,double t,double r,double b){return right>=l&&left<=r&&bottom>=t&&top<=b;}
    }
    private static boolean covers(List<Node> polygon,double x,double y){
        for (int i = 0; i < polygon.size(); i++) {
            Node a = polygon.get(i), b = polygon.get((i + 1) % polygon.size());
            if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < -1e-10) return false;
        }
        return true;
    }
    private static List<double[]> merged(List<double[]> intervals){
        if (intervals.size() == 1) return intervals;
        // Same interval union as eraser/region.ts: cut each original segment
        // once, rather than repeatedly copying its survivors for every MOVE.
        intervals.sort(Comparator.comparingDouble(hit->hit[0]));
        List<double[]> result=new ArrayList<>();
        for(double[] hit:intervals){
            if(hit[1]-hit[0]<=1e-10)continue;
            double[] previous=result.isEmpty()?null:result.get(result.size()-1);
            if(previous!=null&&hit[0]<=previous[1]+1e-10)previous[1]=Math.max(previous[1],hit[1]);
            else result.add(hit);
        }
        return result;
    }
    private static boolean cut(Stroke stroke,List<Sweep> sweeps) {
        List<List<Node>> polygons=new ArrayList<>();
        int through = 0;
        for(Sweep sweep:sweeps){
            through = Math.max(through, sweep.through);
            // HCanvas quickContains/quickReject: a fully covered stroke needs
            // neither interpolation nor reconstruction of its dense centerline.
            if(sweep.through==Integer.MAX_VALUE&&sweep.left<=stroke.left&&sweep.top<=stroke.top&&
                sweep.right>=stroke.right&&sweep.bottom>=stroke.bottom&&covers(sweep.area,stroke.left,stroke.top)&&covers(sweep.area,stroke.right,stroke.top)
                &&covers(sweep.area,stroke.right,stroke.bottom)&&covers(sweep.area,stroke.left,stroke.bottom)){
                stroke.pieces=Collections.emptyList();stroke.nib=false;return true;
            }
            polygons.add(sweep.forCap(stroke.cap));
        }
        // Reject groups of adjacent sweeps at once. Keep exact polygon
        // intersections for hits, including varying elliptical brush widths.
        final int block = 8;
        double[] boxes = new double[((sweeps.size() + block - 1) / block) * 4];
        for (int i = 0; i < sweeps.size(); i++) {
            int offset = i / block * 4;
            Sweep sweep = sweeps.get(i);
            boolean first = i % block == 0;
            boxes[offset] = first ? sweep.left : Math.min(boxes[offset], sweep.left);
            boxes[offset+1] = first ? sweep.top : Math.min(boxes[offset+1], sweep.top);
            boxes[offset+2] = first ? sweep.right : Math.max(boxes[offset+2], sweep.right);
            boxes[offset+3] = first ? sweep.bottom : Math.max(boxes[offset+3], sweep.bottom);
        }
        boolean touched=false;
        if(stroke.nib&&stroke.nibSource<=through)for(Sweep sweep:sweeps){
            if (stroke.nibSource > sweep.through) continue;
            boolean hit=contains(stroke.outline,sweep.from)||contains(stroke.outline,sweep.to);
            for(int i=1;!hit&&i<stroke.outline.size();i++)hit=interval(stroke.outline.get(i-1),stroke.outline.get(i),sweep.area,null)!=null;
            if(hit){touched=true;stroke.nib=false;break;}
        }
        List<List<Node>> output=new ArrayList<>();
        for(List<Node> samples:stroke.pieces){
            if(samples.size()==1){
                Node point=samples.get(0);boolean hit=false;
                for (int j = 0; j < sweeps.size(); j++) {
                    if (point.source <= sweeps.get(j).through && interval(point,point,polygons.get(j),stroke)!=null) {
                        hit=true;break;
                    }
                }
                if(hit)touched=true;else output.add(samples);continue;
            }
            List<Node> current = null;
            List<double[]> hits=new ArrayList<>();
            for(int i=1;i<samples.size();i++){
                hits.clear();
                Node a=samples.get(i-1),b=samples.get(i);
                if(b.source<=through){
                    double radius=stroke.brush?Math.max(a.width,b.width)/2:stroke.cap/2;
                    double left=Math.min(a.x,b.x)-radius, right=Math.max(a.x,b.x)+radius;
                    double top=Math.min(a.y,b.y)-radius, bottom=Math.max(a.y,b.y)+radius;
                    for(int j=0;j<sweeps.size();j++){
                        if (j % block == 0) {
                            int offset = j / block * 4;
                            if (boxes[offset] > right || boxes[offset+1] > bottom ||
                                    boxes[offset+2] < left || boxes[offset+3] < top) {
                                j += block - 1;
                                continue;
                            }
                        }
                        Sweep sweep=sweeps.get(j);
                        if(b.source > sweep.through || !sweep.overlaps(left,top,right,bottom))continue;
                        double[] hit=interval(a,b,polygons.get(j),stroke);
                        if(hit!=null&&hit[1]-hit[0]>1e-10){
                            hits.add(hit);
                            if(hit[0]<=0&&hit[1]>=1){hits.clear();hits.add(hit);break;}
                        }
                    }
                }
                if (hits.isEmpty()) {
                    if (current != null) {
                        if (current.isEmpty()) current.add(a);
                        current.add(b);
                    }
                    continue;
                }
                if (current == null) current = i == 1 ? new ArrayList<>() : new ArrayList<>(samples.subList(0, i));
                touched=true;double start=0;
                for(double[] hit:merged(hits)){
                    if(hit[0]>start){if(current.isEmpty())current.add(start==0?a:a.mix(b,start));current.add(a.mix(b,hit[0]));}
                    if(!current.isEmpty()){output.add(current);current=new ArrayList<>();}
                    start=Math.max(start,hit[1]);
                }
                if(start<1){current.add(a.mix(b,start));current.add(b);}
            }
            if (current == null) output.add(samples);
            else if (!current.isEmpty()) output.add(current);
        }
        if(touched)stroke.pieces=output;
        return touched;
    }
    JSONArray erase(String sweep, double width, double height) throws JSONException {
        int stride = 2 * Double.BYTES;
        int maxPoints = 120001;
        if (sweep.length() > 4 * ((maxPoints * stride + 2) / 3)) {
            throw new IllegalArgumentException("Invalid eraser path");
        }
        ByteBuffer packed = ByteBuffer.wrap(Base64.decode(sweep, Base64.NO_WRAP));
        if (packed.remaining() % stride != 0 || packed.remaining() / stride > maxPoints) {
            throw new IllegalArgumentException("Invalid eraser path");
        }
        List<Node> points = new ArrayList<>(packed.remaining() / stride);
        while (packed.hasRemaining()) {
            double x = packed.getDouble(), y = packed.getDouble();
            if (!Double.isFinite(x + y)) throw new IllegalArgumentException("Invalid eraser point");
            points.add(new Node(x, y, 0, 0, 0));
        }
        Set<String> changed = applySweep(points, width, height);
        JSONArray output = new JSONArray();
        for (String id : changed) {
            Stroke stroke = strokes.get(id);
            output.put(result(stroke).put("id", id));
        }
        return output;
    }

    private Set<String> applySweep(List<Node> points, double width, double height) {
        if(!Double.isFinite(width+height)||width<=0||height<=0||points.size()<2) throw new IllegalArgumentException("Invalid native sweep");
        Set<String> changed=new LinkedHashSet<>();
        Candidates candidates = new Candidates();
        // Bound temporary candidate references even when JS returns thousands
        // of queued samples over dense ink. Every sample is processed in order.
        for(int start=1;start<points.size();start+=128){
            Map<String,List<Sweep>> affected=new LinkedHashMap<>();
            for(int i=start;i<Math.min(points.size(),start+128);i++){
                Node from=points.get(i-1),to=points.get(i);Sweep sweep=new Sweep(from,to,width,height,Integer.MAX_VALUE);
                for(String id:candidates.forSweep(sweep)){
                    Stroke stroke=strokes.get(id);
                    if(stroke!=null&&sweep.overlaps(stroke.left,stroke.top,stroke.right,stroke.bottom))affected.computeIfAbsent(id,unused->new ArrayList<>()).add(sweep);
                }
            }
            for(Map.Entry<String,List<Sweep>> entry:affected.entrySet()){
                Stroke stroke=strokes.get(entry.getKey());
                if(cut(stroke,entry.getValue())) changed.add(stroke.id);
            }
        }
        for (String id : changed) {
            Stroke stroke = strokes.get(id);
            unindex(stroke);
            index(stroke);
        }
        return changed;
    }

    private static void writePoint(ByteBuffer packed, Node point) {
        packed.putDouble(point.x).putDouble(point.y).putDouble(point.pressure)
            .putDouble(point.distance).putDouble(point.width);
    }

    private static JSONObject result(Stroke stroke) throws JSONException {
        // A negative count encodes two exact endpoints around a contiguous
        // range of the original binary samples. Mixed/interpolated runs stay literal.
        int size = 0;
        int[] starts = new int[stroke.pieces.size()];
        for (int i = 0; i < starts.length; i++) {
            List<Node> piece = stroke.pieces.get(i);
            int start = piece.size() > 2 ? piece.get(1).sampleIndex : -1;
            for (int k = 2; start >= 0 && k < piece.size() - 1; k++) {
                if (piece.get(k).sampleIndex != start + k - 1) start = -1;
            }
            starts[i] = start;
            size = Math.addExact(size, start >= 0 ? 88 :
                Math.addExact(Integer.BYTES, Math.multiplyExact(piece.size(), 5 * Double.BYTES)));
        }
        ByteBuffer packed = ByteBuffer.allocate(size);
        for (int i = 0; i < starts.length; i++) {
            List<Node> piece = stroke.pieces.get(i);
            if (starts[i] >= 0) {
                packed.putInt(-piece.size()).putInt(starts[i]);
                writePoint(packed, piece.get(0));
                writePoint(packed, piece.get(piece.size() - 1));
            } else {
                packed.putInt(piece.size());
                for (Node point : piece) writePoint(packed, point);
            }
        }
        return new JSONObject().put("pieces", Base64.encodeToString(packed.array(), Base64.NO_WRAP))
            .put("nibHit", !stroke.nib);
    }

    JSONObject clip(JSONObject update,JSONArray cuts) throws JSONException {
        synchronize(new JSONArray().put(update),new JSONArray());
        // One active contact, so no scene lookup or reindexing between cuts.
        // Each sweep keeps its own sample cutoff, even on a returning stroke.
        Stroke stroke = strokes.get(update.getString("id"));
        List<Sweep> batch = new ArrayList<>();
        for(int i=0;i<cuts.length();i++){
            JSONObject cut=cuts.getJSONObject(i);int at=cut.getInt("at");
            if(at<0)throw new IllegalArgumentException("Invalid ink cut order");
            double width = cut.getDouble("width"), height = cut.getDouble("height");
            List<Node> path = nodes(cut.getJSONArray("path"), false);
            if (!Double.isFinite(width + height) || width <= 0 || height <= 0 || path.size() < 2)
                throw new IllegalArgumentException("Invalid native sweep");
            for (int j = 1; j < path.size(); j++) {
                Sweep sweep = new Sweep(path.get(j - 1), path.get(j), width, height, at);
                if (!sweep.overlaps(stroke.left, stroke.top, stroke.right, stroke.bottom)) continue;
                batch.add(sweep);
                if (batch.size() == 128) {
                    cut(stroke, batch);
                    batch.clear();
                }
            }
        }
        if (!batch.isEmpty()) cut(stroke, batch);
        return result(stroke);
    }
}
