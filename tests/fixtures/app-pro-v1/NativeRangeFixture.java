package org.renegade.nativeapp;
import java.io.*;
import java.util.Arrays;
public final class NativeRangeFixture {
  interface Checked {void run() throws Exception;}
  static void denied(Checked c)throws Exception{try{c.run();throw new AssertionError("accepted invalid response");}catch(IOException expected){}}
  static void eq(boolean ok){if(!ok)throw new AssertionError();}
  public static void main(String[] args)throws Exception{
    String revision="a".repeat(64),mime="audio/wav";
    byte[] sample={4,5,6,7};
    eq(ReaderRange.length(6,100,10)==4);
    eq(ReaderRange.length(0,Integer.MAX_VALUE,Long.MAX_VALUE)==ReaderRange.MAX);
    eq(ReaderRange.length(10,1,10)==-1);
    denied(()->ReaderRange.length(-1,1,10));
    eq(Arrays.equals(sample,ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 6-9/10",mime,revision,null,4,6,4,10,mime,revision)));
    for(int status:new int[]{200,302,401,404,416})denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),status,"bytes 6-9/10",mime,revision,null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 0-3/10",mime,revision,null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 6-9/12",mime,revision,null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 6-9/10","text/html",revision,null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 6-9/10",mime,"b".repeat(64),null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(sample),206,"bytes 6-9/10",mime,revision,"gzip",4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(new byte[3]),206,"bytes 6-9/10",mime,revision,null,4,6,4,10,mime,revision));
    denied(()->ReaderRange.verify(new ByteArrayInputStream(new byte[5]),206,"bytes 6-9/10",mime,revision,null,4,6,4,10,mime,revision));
    System.out.println("NativeRangeFixture PASS: range, EOF, cap, redirects, denial, identity, MIME, revision, short/oversize");
  }
}
