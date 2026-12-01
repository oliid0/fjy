package com.fcjy.fcboard;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.webkit.WebResourceResponse;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class CoursewareSourceTest {
    public static final class ByteWindowResult {
        final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
        volatile String json;
        @android.webkit.JavascriptInterface public void complete(String value) {
            json = value;
            done.countDown();
        }
    }

    @Test public void webViewFetchesMiddleAndTailByteWindowsExactlyOnce() throws Exception {
        android.content.Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File root = new File(context.getFilesDir(), "courseware");
        assertTrue(root.isDirectory() || root.mkdirs());
        String key = java.util.UUID.randomUUID().toString();
        File file = new File(root, key);
        Files.write(file.toPath(), "%PDF-abcdefghij".getBytes(StandardCharsets.UTF_8));
        ByteWindowResult result = new ByteWindowResult();
        java.util.concurrent.atomic.AtomicReference<android.webkit.WebView> web = new java.util.concurrent.atomic.AtomicReference<>();
        try {
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
                android.webkit.WebView view = new android.webkit.WebView(context);
                web.set(view);
                view.getSettings().setJavaScriptEnabled(true);
                view.addJavascriptInterface(result, "fcByteWindowResult");
                view.setWebViewClient(new android.webkit.WebViewClient() {
                    @Override public WebResourceResponse shouldInterceptRequest(android.webkit.WebView owner, android.webkit.WebResourceRequest request) {
                        return CoursewareSource.intercept(context, android.net.Uri.parse("https://localhost"), request);
                    }
                });
                String script = "Promise.all(['0-4','5-7','13-14'].map(async range=>{const r=await fetch('/_fc_courseware/" + key
                    + "?range='+range);return {status:r.status,text:await r.text()}}))"
                    + ".then(value=>fcByteWindowResult.complete(JSON.stringify(value)))"
                    + ".catch(error=>fcByteWindowResult.complete(JSON.stringify({error:String(error)})));";
                view.loadDataWithBaseURL("https://localhost/", "<html><script>" + script + "</script></html>", "text/html", "UTF-8", null);
            });
            assertTrue("Byte-window fetch did not complete", result.done.await(30, java.util.concurrent.TimeUnit.SECONDS));
            org.json.JSONArray windows = new org.json.JSONArray(result.json);
            for (int index = 0; index < windows.length(); index++) assertEquals(206, windows.getJSONObject(index).getInt("status"));
            assertEquals("%PDF-", windows.getJSONObject(0).getString("text"));
            assertEquals("abc", windows.getJSONObject(1).getString("text"));
            assertEquals("ij", windows.getJSONObject(2).getString("text"));
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> { if (web.get() != null) web.get().destroy(); });
            assertTrue(file.delete());
        }
    }

    private static String text(WebResourceResponse response) throws Exception {
        try (InputStream input = response.getData()) {
            java.io.ByteArrayOutputStream result = new java.io.ByteArrayOutputStream();
            byte[] chunk = new byte[64];
            int count;
            while ((count = input.read(chunk)) != -1) result.write(chunk, 0, count);
            return result.toString("UTF-8");
        }
    }

    @Test public void servesExactByteRangesAndHeadWithoutReadingTheRest() throws Exception {
        File file = File.createTempFile("courseware-test-", ".pdf",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        try {
            Files.write(file.toPath(), "%PDF-abcdefghij".getBytes(StandardCharsets.UTF_8));
            WebResourceResponse partial = CoursewareSource.serve(file, "bytes=5-7", false);
            assertEquals(206, partial.getStatusCode());
            assertEquals("bytes 5-7/15", partial.getResponseHeaders().get("Content-Range"));
            assertEquals("3", partial.getResponseHeaders().get("Content-Length"));
            assertEquals("abc", text(partial));
            WebResourceResponse suffix = CoursewareSource.serve(file, "bytes=-2", false);
            assertEquals("ij", text(suffix));
            WebResourceResponse head = CoursewareSource.serve(file, null, true);
            assertEquals(200, head.getStatusCode());
            assertEquals("15", head.getResponseHeaders().get("Content-Length"));
            assertEquals("", text(head));
            WebResourceResponse missing = CoursewareSource.serve(file, "bytes=20-", false);
            assertEquals(416, missing.getStatusCode());
            assertEquals("bytes */15", missing.getResponseHeaders().get("Content-Range"));
            assertNotNull(missing.getData());
            assertEquals("", text(missing));
        } finally {
            assertTrue(file.delete());
        }
    }

    @Test public void streamsWorksheetMetricsWithOnlyTheRequestedRows() throws Exception {
        File file = File.createTempFile("courseware-sheet-", ".xlsx",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        try {
            try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(file.toPath()))) {
                part(zip, "xl/workbook.xml", "<workbook xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'><sheets><sheet name='Data' r:id='r1'/></sheets></workbook>");
                part(zip, "xl/_rels/workbook.xml.rels", "<Relationships><Relationship Id='r1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet' Target='worksheets/sheet1.xml'/></Relationships>");
                part(zip, "xl/worksheets/sheet1.xml", "<worksheet><dimension ref='A1:C81'/><sheetViews><sheetView><pane xSplit='1' ySplit='3' state='frozen'/></sheetView></sheetViews><cols><col min='2' max='3' width='20' hidden='1'/></cols><sheetData><row r='1' ht='30'><c r='B1'><v>7</v></c></row><row r='81' ht='45'><c r='B81'><f>A81+1</f><v>8</v></c></row></sheetData><mergeCells count='1'><mergeCell ref='B1:C1'/></mergeCells><dataValidations count='1'><dataValidation type='list' allowBlank='1' sqref='B79:B81'><formula1>&quot;a,b&quot;</formula1></dataValidation></dataValidations></worksheet>");
            }
            assertEquals(2, CoursewareSheets.pages(file).length());
            JSONObject first = CoursewareSheets.page(file, 0);
            assertEquals(3, first.getInt("freezeRows"));
            assertEquals(1, first.getInt("freezeColumns"));
            assertEquals("B1:C1", first.getJSONArray("merges").getString(0));
            assertEquals("B79:B81", first.getJSONArray("rules").getJSONObject(0).getString("refs"));
            assertEquals(40, first.getJSONArray("rows").getJSONObject(0).getInt("height"));
            JSONObject metric = first.getJSONArray("columns").getJSONObject(0);
            assertEquals(145, metric.getInt("width"));
            assertTrue(metric.getBoolean("hidden"));
            JSONObject next = CoursewareSheets.page(file, 1);
            assertEquals(0, next.getInt("freezeRows"));
            assertEquals(0, next.getJSONArray("merges").length());
            assertEquals(1, next.getJSONArray("rules").length());
            assertEquals(1, next.getJSONArray("rows").length());
            JSONObject row = next.getJSONArray("rows").getJSONObject(0);
            assertEquals(80, row.getInt("row"));
            assertEquals(60, row.getInt("height"));
            assertEquals("A81+1", row.getJSONArray("cells").getJSONObject(0).getString("formula"));
        } finally {
            assertTrue(file.delete());
        }
    }

    @Test public void readsQuotedCsvAcrossNativePages() throws Exception {
        File file = File.createTempFile("csv-", ".csv",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        try {
            StringBuilder csv = new StringBuilder("sep=;\r\n");
            for (int index = 0; index < 82; index++) {
                csv.append(index == 80 ? "001;\"教室\n第二行\"\r\n" : index + ";visible\r\n");
            }
            Files.write(file.toPath(), csv.toString().getBytes(StandardCharsets.UTF_8));
            assertEquals(2, CoursewareCsv.pages(file, false).length());
            org.json.JSONArray rows = CoursewareCsv.page(file, false, 1).getJSONArray("rows");
            assertEquals(2, rows.length());
            assertEquals(80, rows.getJSONObject(0).getInt("row"));
            assertEquals("001", rows.getJSONObject(0).getJSONArray("cells").getJSONObject(0).getString("value"));
            assertEquals("教室\n第二行", rows.getJSONObject(0).getJSONArray("cells").getJSONObject(1).getString("value"));
        } finally {
            assertTrue(file.delete());
        }
    }

    @Test public void exposesWorksheetDrawingMetadataAndStreamsOnlySupportedPackageParts() throws Exception {
        File file = File.createTempFile("worksheet-drawing-", ".xlsx",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        String officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        try {
            try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(file.toPath()))) {
                part(zip, "xl/workbook.xml", "<workbook xmlns:r='" + officeRel + "'><sheets><sheet name='Picture' r:id='sheet'/></sheets></workbook>");
                part(zip, "xl/_rels/workbook.xml.rels", "<Relationships><Relationship Id='sheet' Type='" + officeRel + "/worksheet' Target='worksheets/sheet1.xml'/></Relationships>");
                part(zip, "xl/worksheets/sheet1.xml", "<worksheet xmlns:r='" + officeRel + "'><dimension ref='A1'/><sheetData/><drawing r:id='draw'/><picture r:id='background'/></worksheet>");
                part(zip, "xl/drawings/drawing1.xml", "<wsDr/>");
                part(zip, "xl/media/cover.png", "image-content");
            }
            JSONObject graphics = CoursewareSheets.page(file, 0).getJSONObject("graphics");
            assertEquals("xl/worksheets/sheet1.xml", graphics.getString("part"));
            assertEquals("draw", graphics.getString("drawing"));
            assertEquals("background", graphics.getString("background"));
            WebResourceResponse drawing = CoursewareSource.sheetPart(file, "xl/drawings/drawing1.xml");
            assertEquals(200, drawing.getStatusCode());
            assertEquals("application/xml", drawing.getMimeType());
            assertEquals("<wsDr/>", text(drawing));
            WebResourceResponse image = CoursewareSource.sheetPart(file, "xl/media/cover.png");
            assertEquals("image/png", image.getMimeType());
            assertEquals("image-content", text(image));
            assertEquals(404, CoursewareSource.sheetPart(file, "xl/workbook.xml").getStatusCode());
        } finally {
            assertTrue(file.delete());
        }
    }

    private static void part(ZipOutputStream zip, String path, String content) throws Exception {
        zip.putNextEntry(new ZipEntry(path));
        zip.write(content.getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
    }

}
