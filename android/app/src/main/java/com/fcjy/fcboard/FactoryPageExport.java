package com.fcjy.fcboard;

import android.graphics.BitmapFactory;
import com.getcapacitor.JSArray;
import java.io.*;
import java.util.*;
import org.json.JSONObject;

/** ChooseFileListener SAVE_JPG / SAVE_PDF and PDFUtil's actual A4 image flow. */
final class FactoryPageExport {
    static final long MAX_BYTES = 64L * 1024 * 1024;

    enum Kind {
        BOARD("bzd", "application/octet-stream"),
        IMAGE("jpg", "image/jpeg"),
        PDF("pdf", "application/pdf"),
        DOCUMENT_PDF("pdf", "application/pdf"),
        WORD("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        WORD_TEMPLATE("dotx", "application/vnd.openxmlformats-officedocument.wordprocessingml.template"),
        SHEET("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        MACRO_SHEET("xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12"),
        BINARY_SHEET("xls", "application/vnd.ms-excel"),
        OPEN_SHEET("ods", "application/vnd.oasis.opendocument.spreadsheet"),
        CSV("csv", "text/csv"),
        MD("md", "text/markdown"),
        MARKDOWN("markdown", "text/markdown");

        final String extension, mime;

        Kind(String extension, String mime) {
            this.extension = extension;
            this.mime = mime;
        }

        static Kind read(String extension) throws IOException {
            if ("document-pdf".equals(extension)) return DOCUMENT_PDF;
            for (Kind kind : values()) {
                if (kind.extension.equals(extension)) return kind;
            }
            throw new IOException("Unsupported whiteboard file type");
        }

        boolean rasterPages() { return this == IMAGE || this == PDF; }

        boolean markdown() { return this == MD || this == MARKDOWN; }
    }

    static final class Page {
        final int number;final long size;
        Page(int number,long size){this.number=number;this.size=size;}
    }
    static List<Page> manifest(JSArray values,long size) throws Exception {
        if(values==null || values.length()<1 || values.length()>100)throw new IOException("Choose 1 to 100 export pages");
        List<Page> pages=new ArrayList<>();long total=0;int previous=0;
        for(int i=0;i<values.length();i++){
            JSONObject value=values.getJSONObject(i);int number=value.getInt("page");long bytes=value.getLong("size");
            if(number<=previous || number>100 || bytes<1 || bytes>16*1024*1024 || value.getDouble("page")!=number || value.getDouble("size")!=bytes)throw new IOException("Invalid export page");
            pages.add(new Page(number,bytes));previous=number;total+=bytes;
        }
        if(total!=size || total>MAX_BYTES)throw new IOException("Incomplete page export");
        return pages;
    }
    static final class Prepared {
        final File folder;final List<File> files;
        Prepared(File folder,List<File> files){this.folder=folder;this.files=files;}
        void clear(){File[] children=folder.listFiles();if(children!=null)for(File file:children)file.delete();folder.delete();}
    }
    static Prepared prepare(File staged,File cache,Kind kind,List<Page> pages,String title) throws Exception {
        File folder=new File(cache,"page-export-"+UUID.randomUUID());if(!folder.mkdir())throw new IOException("Cannot prepare page files");
        Prepared output=new Prepared(folder,new ArrayList<>());
        try(InputStream input=new FileInputStream(staged)){
            byte[] buffer=new byte[65536];
            for(Page page:pages){
                File file=new File(folder,page.number+".jpg");
                try(FileOutputStream stream=new FileOutputStream(file)){
                    for(long remaining=page.size;remaining>0;){int count=input.read(buffer,0,(int)Math.min(buffer.length,remaining));if(count<1)throw new IOException("Incomplete page image");stream.write(buffer,0,count);remaining-=count;}
                }
                BitmapFactory.Options options=new BitmapFactory.Options();options.inJustDecodeBounds=true;BitmapFactory.decodeFile(file.getAbsolutePath(),options);
                if(!"image/jpeg".equals(options.outMimeType) || options.outWidth<1 || options.outWidth>4096 || options.outHeight<1 || options.outHeight>4096)throw new IOException("Invalid exported JPEG page");
                output.files.add(file);
            }
            if(input.read()!=-1)throw new IOException("Unexpected page data");
            if(kind==Kind.PDF){File pdf=new File(folder,"selected.pdf");writePdf(output.files,pdf,title);output.files.clear();output.files.add(pdf);}
            return output;
        }catch(Exception error){output.clear();throw error;}
    }
    /** PDFUtil: A4 (595x842), margins 50/50/30/30, 18pt title,
     * scaleToFit(500,500), centered. PdfDocument.add(Image) adds leading/2 (13.5pt). */
    static void writePdf(List<File> images,File target,String title) throws Exception {
        android.graphics.pdf.PdfDocument pdf=new android.graphics.pdf.PdfDocument();
        android.graphics.pdf.PdfDocument.Page page=null;
        try{
            page=pdf.startPage(new android.graphics.pdf.PdfDocument.PageInfo.Builder(595,842,1).create());int number=1;
            android.graphics.Paint text=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);text.setTextSize(18);text.setColor(android.graphics.Color.BLACK);text.setTextAlign(android.graphics.Paint.Align.CENTER);text.setTypeface(android.graphics.Typeface.create(android.graphics.Typeface.SANS_SERIF,android.graphics.Typeface.BOLD));
            page.getCanvas().drawText(title,595f/2,57,text);float cursor=57;
            for(File file:images){
                BitmapFactory.Options options=new BitmapFactory.Options();options.inJustDecodeBounds=true;BitmapFactory.decodeFile(file.getAbsolutePath(),options);
                BoardAttachments.PdfPageSpec spec=new BoardAttachments.PdfPageSpec(options.outWidth,options.outHeight,images.size());
                float scale=Math.min(500f/options.outWidth,500f/options.outHeight),width=options.outWidth*scale,height=options.outHeight*scale;
                if(cursor+height>812){pdf.finishPage(page);page=null;page=pdf.startPage(new android.graphics.pdf.PdfDocument.PageInfo.Builder(595,842,++number).create());cursor=30;}
                options.inJustDecodeBounds=false;options.inSampleSize=spec.sampleSize;
                android.graphics.Bitmap bitmap=BitmapFactory.decodeFile(file.getAbsolutePath(),options);if(bitmap==null)throw new IOException("Could not decode exported page");
                try{
                    if(bitmap.getWidth()!=spec.width || bitmap.getHeight()!=spec.height){android.graphics.Bitmap scaled=android.graphics.Bitmap.createScaledBitmap(bitmap,spec.width,spec.height,true);bitmap.recycle();bitmap=scaled;}
                    android.graphics.Paint paint=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG|android.graphics.Paint.FILTER_BITMAP_FLAG);
                    page.getCanvas().drawBitmap(bitmap,null,new android.graphics.RectF((595-width)/2,cursor+13.5f,(595+width)/2,cursor+13.5f+height),paint);
                }finally{bitmap.recycle();}
                cursor+=height+13.5f;
            }
            pdf.finishPage(page);page=null;
            try(FileOutputStream output=new FileOutputStream(target)){pdf.writeTo(output);}
        }finally{if(page!=null)pdf.finishPage(page);pdf.close();}
    }
}
