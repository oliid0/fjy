package com.fcjy.fcboard;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PushbackReader;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Read delimited files in record order. Only the requested records reach the WebView. */
final class CoursewareCsv {
    private static final int ROWS_PER_PAGE = 80;
    private static final int PROBE_BYTES = 64 * 1024;
    private static final Map<String, Source> sources = new LinkedHashMap<>();

    private static final class Source {
        final Charset charset;
        final char delimiter;
        final boolean header;
        final int rows;
        final List<Integer> widths;

        Source(Charset charset, char delimiter, boolean header, int rows, List<Integer> widths) {
            this.charset = charset;
            this.delimiter = delimiter;
            this.header = header;
            this.rows = rows;
            this.widths = widths;
        }
    }

    private static PushbackReader reader(File file, Charset charset) throws IOException {
        PushbackReader reader = new PushbackReader(new BufferedReader(
            new InputStreamReader(new FileInputStream(file), charset)), 2);
        int first = reader.read();
        if (first != -1 && first != '\uFEFF') reader.unread(first);
        return reader;
    }

    private static List<String> row(PushbackReader input, char delimiter) throws IOException {
        List<String> fields = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean start = true, quoted = false, seen = false;
        for (int value = input.read(); value != -1; value = input.read()) {
            seen = true;
            char c = (char)value;
            if (quoted) {
                if (c == '"') {
                    int next = input.read();
                    if (next == '"') field.append('"');
                    else {
                        quoted = false;
                        if (next != -1) input.unread(next);
                    }
                } else field.append(c);
            } else if (start && c == '"') {
                quoted = true;
                start = false;
            } else if (c == delimiter || c == '\r' || c == '\n') {
                fields.add(field.toString());
                field.setLength(0);
                start = true;
                if (c == '\r') {
                    int next = input.read();
                    if (next != -1 && next != '\n') input.unread(next);
                }
                if (c != delimiter) return fields;
            } else {
                field.append(c);
                start = false;
            }
        }
        if (quoted) throw new IOException("Unclosed delimited field");
        if (!seen) return null;
        fields.add(field.toString());
        return fields;
    }

    private static Charset charset(byte[] sample, int length) {
        if (length >= 2 && sample[0] == (byte)0xff && sample[1] == (byte)0xfe) return StandardCharsets.UTF_16LE;
        if (length >= 2 && sample[0] == (byte)0xfe && sample[1] == (byte)0xff) return StandardCharsets.UTF_16BE;
        if (length >= 3 && sample[0] == (byte)0xef && sample[1] == (byte)0xbb && sample[2] == (byte)0xbf)
            return StandardCharsets.UTF_8;
        return StandardCharsets.UTF_8.newDecoder()
            .decode(ByteBuffer.wrap(sample, 0, length), CharBuffer.allocate(length), false).isError()
            ? Charset.forName("GB18030") : StandardCharsets.UTF_8;
    }

    private static synchronized Source index(File file, boolean tsv) throws IOException {
        String key = file.getAbsolutePath() + (tsv ? "/tsv" : "/csv");
        Source cached = sources.get(key);
        if (cached != null) return cached;
        byte[] sample = new byte[PROBE_BYTES];
        int length = 0;
        try (FileInputStream input = new FileInputStream(file)) {
            while (length < sample.length) {
                int read = input.read(sample, length, sample.length - length);
                if (read < 0) break;
                length += read;
            }
        }
        Charset charset = charset(sample, length);
        String prefix = new String(sample, 0, length, charset).replaceFirst("^\uFEFF", "");
        String header = prefix.split("[\\r\\n]", 2)[0];
        boolean declared = header.length() == 5 && header.regionMatches(true, 0, "sep=", 0, 4);
        char delimiter = tsv ? '\t' : ',';
        if (declared) delimiter = header.charAt(4);
        else if (!tsv) {
            int best = 0;
            for (char candidate : new char[]{',', '\t', ';', '|'}) {
                Map<Integer, Integer> widths = new LinkedHashMap<>();
                try (PushbackReader input = new PushbackReader(new java.io.StringReader(prefix), 2)) {
                    for (int n = 0; n < 100; n++) {
                        List<String> record = row(input, candidate);
                        if (record == null) break;
                        if (record.size() > 1) widths.merge(record.size(), 1, Integer::sum);
                    }
                } catch (IOException truncatedProbe) {
                    // The probe can end inside a quoted field. Completed records still guide detection.
                }
                for (Map.Entry<Integer, Integer> width : widths.entrySet()) {
                    int score = width.getValue();
                    if (score > best) {
                        best = score;
                        delimiter = candidate;
                    }
                }
            }
        }
        int rows = 0;
        List<Integer> widths = new ArrayList<>();
        try (PushbackReader input = reader(file, charset)) {
            if (declared) skipHeader(input);
            for (List<String> record = row(input, delimiter); record != null; record = row(input, delimiter)) {
                int columns = Math.min(record.size(), 16384);
                while (widths.size() < columns) widths.add(70);
                if (rows < 10) {
                    for (int column = 0; column < columns; column++) {
                        int width = Math.min(300, Math.min(100, record.get(column).length()) * 8);
                        if (width > widths.get(column)) widths.set(column, width);
                    }
                }
                rows++;
            }
        }
        Source source = new Source(charset, delimiter, declared, Math.max(1, rows), widths);
        if (sources.size() >= 4) sources.remove(sources.keySet().iterator().next());
        sources.put(key, source);
        return source;
    }

    private static void skipHeader(PushbackReader input) throws IOException {
        int value;
        do { value = input.read(); } while (value != -1 && value != '\r' && value != '\n');
        if (value == '\r') {
            int next = input.read();
            if (next != -1 && next != '\n') input.unread(next);
        }
    }

    static JSONArray pages(File file, boolean tsv) throws Exception {
        Source source = index(file, tsv);
        JSONArray pages = new JSONArray();
        for (int start = 0; start < source.rows; start += ROWS_PER_PAGE) {
            int end = Math.min(source.rows - 1, start + ROWS_PER_PAGE - 1);
            String name = source.rows <= ROWS_PER_PAGE ? "Sheet1" : "Sheet1 · " + (start + 1) + "–" + (end + 1);
            pages.put(new JSONObject().put("index", pages.length()).put("name", name)
                .put("sheet", new JSONObject().put("name", "Sheet1").put("start", start).put("end", end)));
        }
        return pages;
    }

    static JSONObject page(File file, boolean tsv, int page) throws Exception {
        Source source = index(file, tsv);
        int start = Math.multiplyExact(page, ROWS_PER_PAGE);
        if (start < 0 || start >= source.rows) throw new IOException("Invalid worksheet page");
        JSONArray rows = new JSONArray();
        try (PushbackReader input = reader(file, source.charset)) {
            if (source.header) skipHeader(input);
            for (int index = 0; index < start + ROWS_PER_PAGE; index++) {
                List<String> record = row(input, source.delimiter);
                if (record == null) break;
                if (index < start) continue;
                JSONArray cells = new JSONArray();
                for (int column = 0; column < record.size(); column++) {
                    cells.put(new JSONObject().put("column", column).put("value", record.get(column)));
                }
                rows.put(new JSONObject().put("row", index).put("cells", cells));
            }
        }
        JSONArray columns = new JSONArray();
        for (int column = 0; column < source.widths.size(); column++) {
            columns.put(new JSONObject().put("first", column).put("last", column).put("width", source.widths.get(column)));
        }
        return new JSONObject().put("rows", rows).put("columns", columns);
    }
}
