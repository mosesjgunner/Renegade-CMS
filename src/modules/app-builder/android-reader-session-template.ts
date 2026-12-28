/** APP04A Android source-only transport. Credentials and PKCE are process memory
 * only until independent SDK/keystore proof. No protected response disk cache. */
export const readerSessionJava = String.raw`package org.renegade.nativeapp;

import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import javax.net.ssl.HttpsURLConnection;

final class ReaderSession {
    private final String origin, endpoint, callback;
    private static final int MAX=128*1024;
    private final ReaderPkce pkce;
    // All network operations use the private serial executor. No preferences,
    // intents, exported files, logs, WebViews, or public cache store tokens.
    private String access,refresh,device;
    private long accessUntil,refreshUntil;
    private volatile boolean connected=false,disposed=false;
    ReaderSession(String origin,String appId,String androidId) throws Exception {
        URI u=new URI(origin);
        if(!"https".equals(u.getScheme())||u.getHost()==null||u.getUserInfo()!=null||u.getPort()!=-1||!"".equals(u.getRawPath())||u.getQuery()!=null||u.getFragment()!=null||!uuid(appId)||!androidId.matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+"))throw new IOException("Invalid native scope");
        this.origin=origin;this.endpoint=origin+"/api/native/v1/reader/"+appId+"/";this.callback=androidId+":/oauth2redirect";this.pkce=new ReaderPkce(callback);
    }
    static boolean uuid(String value){return value!=null&&value.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");}
    static boolean secret(String value){return value!=null&&value.matches("[A-Za-z0-9_-]{43}");}
    boolean hasSession(){return connected&&!disposed;}
    boolean isCallback(String link){return pkce.isCallback(link);}
    void clear(){pkce.clear();connected=false;access=null;refresh=null;device=null;accessUntil=0;refreshUntil=0;}
    void dispose(){disposed=true;clear();}
    synchronized String begin() throws Exception {
        if(disposed||connected)throw new IOException("Connection unavailable");
        ReaderPkce.Attempt attempt=pkce.begin(System.currentTimeMillis());
        try {
            JSONObject result=call("authorize","",new JSONObject().put("platform","android").put("returnUri",callback).put("state",attempt.state).put("challenge",attempt.challenge).put("method","S256"),null);
            String url=result.getString("browserUrl");
            String prefix=endpoint+"consent?request=";
            if(!url.startsWith(prefix)||!uuid(url.substring(prefix.length())))throw new IOException("Invalid consent destination");
            return url;
        } catch(Exception e){pkce.clear();throw e;}
    }
    synchronized boolean complete(String link) throws Exception {
        ReaderPkce.Claim claim=pkce.claim(link,System.currentTimeMillis());
        if(claim==null)return false;
        try {replaceTokens(call("exchange","",new JSONObject().put("code",claim.code).put("verifier",claim.verifier).put("state",claim.state).put("returnUri",callback),null),null);return true;}
        catch(Exception e){clear();throw e;}
    }
    private void replaceTokens(JSONObject result,String expectedDevice) throws Exception {
        if(disposed)throw new IOException("Connection unavailable");
        String a=result.getString("accessToken"),r=result.getString("refreshToken"),d=result.getString("deviceId");
        long ae=Instant.parse(result.getString("accessExpiresAt")).toEpochMilli(),re=Instant.parse(result.getString("refreshExpiresAt")).toEpochMilli();
        if(!secret(a)||!secret(r)||!uuid(d)||(expectedDevice!=null&&!expectedDevice.equals(d))||ae>re||re<=System.currentTimeMillis()||ae<=System.currentTimeMillis())throw new IOException("Invalid credential response");
        access=a;refresh=r;device=d;accessUntil=ae;refreshUntil=re;connected=true;
    }
    private void ensureAccess() throws Exception {
        if(!connected||refresh==null||System.currentTimeMillis()>=refreshUntil){clear();throw new IOException("Sign in again");}
        if(System.currentTimeMillis()+10_000L<accessUntil)return;
        // A lost rotating-refresh response cannot be safely retried with old credentials.
        try{replaceTokens(call("refresh","",new JSONObject().put("refreshToken",refresh),null),device);}
        catch(Exception e){clear();throw e;}
    }
    synchronized JSONObject read(String action,String query) throws Exception {
        if(!action.matches("session|profile|membership|community-terms|community-forums|community-threads|community-thread|community-rooms|community-room|community-relationships|community-safety|protected-article|protected-podcasts|inbox|inbox-notice|push-preferences|store-review"))throw new IOException("Unsupported private read");
        ensureAccess();
        try{return call(action,query,null,access);}
        catch(HttpFailure e){if(e.status==401||e.status==404){
            // Resource 404 may represent a revoked entitlement, not login failure.
            // Confirm canonical session separately; never reuse stale private UI.
            try{call("session","",null,access);}catch(Exception denied){clear();}
        }throw e;}
    }
    // The foreground stream has its own connection and never holds the session
    // monitor across network reads. Tokens are snapshotted only under the lock.
    final class InboxWatch {
        private volatile boolean stopped;
        private volatile HttpsURLConnection connection;
        void stop(){stopped=true;HttpsURLConnection c=connection;if(c!=null)c.disconnect();}
        void watch(Runnable resync)throws Exception{
            int failures=0;
            while(!stopped&&hasSession()){
                String token;
                synchronized(ReaderSession.this){ensureAccess();token=access;}
                if(stopped||!secret(token))return;
                HttpsURLConnection c=(HttpsURLConnection)new URL(endpoint+"inbox-stream").openConnection();
                connection=c;
                try{
                    if(stopped)return;
                    c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(8000);c.setReadTimeout(22000);
                    c.setRequestProperty("Accept","text/event-stream");c.setRequestProperty("Accept-Encoding","identity");
                    c.setRequestProperty("Cache-Control","no-store");c.setRequestProperty("Authorization","Bearer "+token);
                    int status=c.getResponseCode();
                    if(status!=200||c.getContentType()==null||!c.getContentType().startsWith("text/event-stream"))throw new HttpFailure(status);
                    try(InputStream in=c.getInputStream()){
                        while(!stopped&&hasSession()){
                            String event=smallLine(in);if(event==null)break;
                            String data=smallLine(in),end=smallLine(in);
                            if(!"event: resync".equals(event)||!"data: {}".equals(data)||!"".equals(end))throw new IOException("Invalid inbox stream");
                            failures=0;if(!stopped)resync.run();
                        }
                    }
                }catch(IOException e){
                    if(stopped)return;
                    if(e instanceof HttpFailure&&((HttpFailure)e).status==404)throw e;
                    if(++failures>=3)throw e;
                }finally{connection=null;c.disconnect();}
                if(!stopped)Thread.sleep(failures==0?2000:Math.min(8000,2000L*failures));
            }
        }
        private String smallLine(InputStream in)throws IOException{
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            while(out.size()<64){int b=in.read();if(b==-1)return out.size()==0?null:out.toString("UTF-8");if(b==10)return out.toString("UTF-8");out.write(b);}
            throw new IOException("Inbox stream line too long");
        }
    }
    synchronized JSONObject write(String action,JSONObject input) throws Exception {
        if(!action.matches("profile|community-terms|community-thread-create|community-reply|community-relationship|community-report|push-preferences|inbox-mark-read|store-handoff"))throw new IOException("Unsupported private write");
        ensureAccess();return call(action,"",input,access);
    }
    synchronized boolean logout() {
        boolean revoked=false;
        try{if(connected){ensureAccess();revoked=call("logout","",new JSONObject(),access).optBoolean("revoked");}}
        catch(Exception ignored){}finally{clear();}
        return revoked;
    }
    synchronized byte[] range(String id,String mime,String revision,long total,long offset,int size)throws Exception{
        if(disposed||!uuid(id)||!ReaderRange.valid(revision,mime,total)||ReaderRange.length(offset,size,total)!=size||size<=0)throw new IOException("Invalid audio range");
        ensureAccess();
        HttpsURLConnection c=(HttpsURLConnection)new URL(endpoint+"protected-podcast-audio?id="+id).openConnection();
        c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);
        c.setRequestProperty("Accept",mime);c.setRequestProperty("Accept-Encoding","identity");c.setRequestProperty("Cache-Control","no-store");
        c.setRequestProperty("Range","bytes="+offset+"-"+(offset+size-1));c.setRequestProperty("X-Renegade-Audio-Revision",revision);
        if(!secret(access))throw new IOException("Invalid credential");c.setRequestProperty("Authorization","Bearer "+access);
        try{
            int status=c.getResponseCode();
            if(status!=206){if(status==401||status==404){try{call("session","",null,access);}catch(Exception denied){clear();}}throw new HttpFailure(status);}
            try(InputStream in=c.getInputStream()){
                byte[] bytes=ReaderRange.verify(in,status,c.getHeaderField("Content-Range"),c.getContentType(),c.getHeaderField("X-Renegade-Audio-Revision"),c.getContentEncoding(),c.getContentLengthLong(),offset,size,total,mime,revision);
                if(disposed||!connected){Arrays.fill(bytes,(byte)0);throw new IOException("Audio unavailable");}return bytes;
            }
        }finally{c.disconnect();}
    }
    private static final class HttpFailure extends IOException {final int status;HttpFailure(int s){super("Request unavailable ("+s+")");status=s;}}
    private JSONObject call(String action,String query,JSONObject input,String bearer)throws Exception{
        if(disposed)throw new IOException("Connection unavailable");
        if(query.length()>1024||query.indexOf('#')>=0||query.indexOf('\r')>=0||query.indexOf('\n')>=0)throw new IOException("Invalid query");
        URL target=new URL(endpoint+action+(query.isEmpty()?"":"?"+query));
        if(!"https".equals(target.getProtocol())||!new URI(origin).getHost().equals(target.getHost())||target.getPort()!=-1||target.getUserInfo()!=null)throw new IOException("Invalid native destination");
        HttpsURLConnection c=(HttpsURLConnection)target.openConnection();
        c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);
        c.setRequestProperty("Accept","application/json");c.setRequestProperty("Cache-Control","no-store");
        if(bearer!=null){if(!secret(bearer))throw new IOException("Invalid credential");c.setRequestProperty("Authorization","Bearer "+bearer);}
        try{
            if(input!=null){byte[] bytes=input.toString().getBytes(StandardCharsets.UTF_8);if(bytes.length>4096)throw new IOException("Request too large");c.setRequestMethod("POST");c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");c.setFixedLengthStreamingMode(bytes.length);try(OutputStream out=c.getOutputStream()){out.write(bytes);}}
            int status=c.getResponseCode();if(status!=200&&status!=201)throw new HttpFailure(status);
            String ct=c.getContentType();if(ct==null||!ct.startsWith("application/json"))throw new IOException("Invalid response type");
            try(InputStream in=c.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){if(out.size()+n>MAX)throw new IOException("Response too large");out.write(b,0,n);}return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));}
        }finally{c.disconnect();}
    }
}
`

export const readerPkceJava = String.raw`package org.renegade.nativeapp;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

/** Process-memory-only OAuth callback owner. No SDK dependency. */
final class ReaderPkce {
    private static final SecureRandom RANDOM=new SecureRandom();
    private final String callback;
    private String verifier,state;
    private long expires;
    ReaderPkce(String callback){this.callback=callback;}
    static String random(){byte[] b=new byte[32];RANDOM.nextBytes(b);return Base64.getUrlEncoder().withoutPadding().encodeToString(b);}
    static String challenge(String verifier)throws Exception{return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)));}
    private static boolean secret(String v){return v!=null&&v.matches("[A-Za-z0-9_-]{43}");}
    static final class Attempt {final String state,challenge;Attempt(String s,String c){state=s;challenge=c;}}
    static final class Claim {final String code,verifier,state;Claim(String c,String v,String s){code=c;verifier=v;state=s;}}
    synchronized Attempt begin(long now)throws Exception{clear();verifier=random();state=random();expires=now+5*60_000L;return new Attempt(state,challenge(verifier));}
    boolean isCallback(String link){return link!=null&&link.startsWith(callback+"?");}
    synchronized void clear(){verifier=null;state=null;expires=0;}
    synchronized Claim claim(String link,long now){
        if(!isCallback(link)||state==null||verifier==null||now>=expires){clear();return null;}
        String v=verifier,s=state;clear();
        try{
            URI uri=new URI(link);
            if(uri.getFragment()!=null||uri.getRawAuthority()!=null||uri.getRawQuery()==null)return null;
            String code=null,returned=null;
            for(String pair:uri.getRawQuery().split("&",-1)){
                String[] kv=pair.split("=",-1);
                if(kv.length!=2||!secret(kv[1]))return null;
                if(kv[0].equals("code")&&code==null)code=kv[1];
                else if(kv[0].equals("state")&&returned==null)returned=kv[1];
                else return null;
            }
            if(code==null||returned==null||!MessageDigest.isEqual(s.getBytes(StandardCharsets.US_ASCII),returned.getBytes(StandardCharsets.US_ASCII)))return null;
            return new Claim(code,v,s);
        }catch(Exception ignored){return null;}
    }
}
`
