/** SDK-independent response validation used by the actual Android source. */
export const readerRangeJava = String.raw`package org.renegade.nativeapp;

import java.io.*;
import java.util.Arrays;

final class ReaderRange {
    static final int MAX=256*1024;
    static boolean valid(String revision,String mime,long total){
        return revision!=null&&revision.matches("[a-f0-9]{64}")&&total>0&&
            ("audio/mpeg".equals(mime)||"audio/mp4".equals(mime)||"audio/ogg".equals(mime)||"audio/wav".equals(mime));
    }
    static int length(long offset,int requested,long total)throws IOException{
        if(offset<0||requested<0||total<=0)throw new IOException("Invalid range");
        if(requested==0)return 0;
        if(offset>=total)return -1;
        return (int)Math.min(Math.min((long)requested,MAX),total-offset);
    }
    static byte[] verify(InputStream in,int status,String contentRange,String mime,String revision,String encoding,long contentLength,
                         long offset,int size,long total,String expectedMime,String expectedRevision)throws IOException{
        if(!valid(expectedRevision,expectedMime,total)||length(offset,size,total)!=size||size<=0||status!=206||
                !("bytes "+offset+"-"+(offset+size-1)+"/"+total).equals(contentRange)||!expectedMime.equals(mime)||
                !expectedRevision.equals(revision)||contentLength!=size||(encoding!=null&&!"identity".equalsIgnoreCase(encoding)))
            throw new IOException("Unverified audio response");
        byte[] buffer=new byte[size];
        try{int pos=0;while(pos<size){int n=in.read(buffer,pos,size-pos);if(n<=0)throw new IOException("Short audio response");pos+=n;}
            if(in.read()!=-1)throw new IOException("Oversized audio response");return buffer;
        }catch(IOException failure){Arrays.fill(buffer,(byte)0);throw failure;}
    }
}
`

export const readerProtectedDataSourceJava = String.raw`package org.renegade.nativeapp;

import android.media.MediaDataSource;
import java.io.IOException;
import java.util.Arrays;

/** Foreground-only; no disk cache, shared URL, or token in an Intent. */
final class ReaderProtectedDataSource extends MediaDataSource {
    private final ReaderSession session;
    private final String id,mime,revision;
    private final long size;
    private volatile boolean closed;
    ReaderProtectedDataSource(ReaderSession session,String id,String mime,String revision,long size)throws IOException{
        if(!ReaderSession.uuid(id)||!ReaderRange.valid(revision,mime,size))throw new IOException("Invalid audio identity");
        this.session=session;this.id=id;this.mime=mime;this.revision=revision;this.size=size;
    }
    @Override public int readAt(long position,byte[] buffer,int offset,int count)throws IOException{
        if(closed||!session.hasSession()||buffer==null||offset<0||count<0||offset>buffer.length-count)throw new IOException("Audio unavailable");
        int length=ReaderRange.length(position,count,size);
        if(length<=0)return length;
        byte[] bytes=null;
        try{
            bytes=session.range(id,mime,revision,size,position,length);
            if(closed||!session.hasSession())throw new IOException("Audio unavailable");
            System.arraycopy(bytes,0,buffer,offset,length);return length;
        }catch(Exception e){close();throw new IOException("Audio access unavailable");}
        finally{if(bytes!=null)Arrays.fill(bytes,(byte)0);}
    }
    @Override public long getSize()throws IOException{if(closed||!session.hasSession())throw new IOException("Audio unavailable");return size;}
    @Override public void close(){closed=true;}
}
`
