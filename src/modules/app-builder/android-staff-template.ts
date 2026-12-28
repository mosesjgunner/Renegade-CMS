import { createHash } from 'node:crypto'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import { renderAndroidProject } from './android-template'
import { readerPkceJava, readerSessionJava } from './android-reader-session-template'

const sha = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')

/** Same bounded HTTPS/PKCE transport as reader, with only explicit staff
 * editorial writes and no reader operations in the staff install. Fail source generation on contract drift. */
function staffSessionSource() {
  const start = readerSessionJava.indexOf('    // The foreground stream')
  const write = readerSessionJava.indexOf('    synchronized JSONObject write(')
  const logout = readerSessionJava.indexOf('    synchronized boolean logout()')
  const range = readerSessionJava.indexOf('    synchronized byte[] range(')
  const failure = readerSessionJava.indexOf('    private static final class HttpFailure')
  if (!(start > 0 && write > start && logout > write && range > logout && failure > range))
    throw Error('Native session template changed.')
  const body =
    readerSessionJava.slice(0, start) +
    readerSessionJava
      .slice(write, logout)
      .replace(
        /if\(!action\.matches\("profile\|community-terms[^"]*"\)\)/,
        'if(!action.matches("staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs"))',
      ) +
    readerSessionJava.slice(logout, range) +
    readerSessionJava.slice(failure)
  const source = body
    .replace(
      '    private static final class HttpFailure',
      staffBinaryUpload + '    private static final class HttpFailure',
    )
    .replace('/api/native/v1/reader/', '/api/native/v1/staff/')
    .replace(
      /if\(!action\.matches\("session\|profile[^"]*"\)\)/,
      'if(!action.matches("session|staff-dashboard|staff-drafts|staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs"))',
    )
    .replace('private static final class HttpFailure', 'static final class HttpFailure')
    .replaceAll('ReaderSession', 'StaffSession')
  if (
    !source.includes(
      'session|staff-dashboard|staff-drafts|staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs',
    ) ||
    source.includes('/api/native/v1/reader/') ||
    !source.includes(
      'staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs"))throw new IOException("Unsupported private write',
    ) ||
    source.includes('community-thread-create')
  )
    throw Error('Staff read contract changed.')
  return source
}

const staffBinaryUpload = String.raw`    synchronized JSONObject uploadChunk(String id,int epoch,int index,long start,long total,byte[] bytes)throws Exception{
        if(disposed||!uuid(id)||epoch<1||index<0||start<0||total<=start||bytes==null||bytes.length<1||bytes.length>8*1024*1024||bytes.length>total-start)throw new IOException("Invalid upload chunk");
        ensureAccess();
        String digest="sha256:"+hex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
        URL target=new URL(endpoint+"staff-upload-chunk?uploadId="+id+"&permissionRevision="+epoch);
        if(!"https".equals(target.getProtocol())||!new URI(origin).getHost().equals(target.getHost())||target.getPort()!=-1||target.getUserInfo()!=null||!secret(access))throw new IOException("Invalid upload destination");
        HttpsURLConnection c=(HttpsURLConnection)target.openConnection();
        c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(8000);c.setReadTimeout(30000);
        c.setRequestMethod("PUT");c.setDoOutput(true);c.setFixedLengthStreamingMode(bytes.length);
        c.setRequestProperty("Authorization","Bearer "+access);c.setRequestProperty("Accept","application/json");c.setRequestProperty("Cache-Control","no-store");
        c.setRequestProperty("Content-Type","application/octet-stream");c.setRequestProperty("Content-Range","bytes "+start+"-"+(start+bytes.length-1)+"/"+total);
        c.setRequestProperty("X-Upload-Chunk-Index",String.valueOf(index));c.setRequestProperty("X-Upload-Chunk-Sha256",digest);c.setRequestProperty("Idempotency-Key",id+":"+index);
        try{
            try(OutputStream out=c.getOutputStream()){out.write(bytes);}
            int status=c.getResponseCode();if(status!=200)throw new HttpFailure(status);
            String ct=c.getContentType();if(ct==null||!ct.startsWith("application/json"))throw new IOException("Invalid upload response");
            try(InputStream in=c.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){if(out.size()+n>MAX)throw new IOException("Response too large");out.write(b,0,n);}return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));}
        }finally{c.disconnect();}
    }
    static String hex(byte[] bytes){StringBuilder out=new StringBuilder();for(byte b:bytes){int x=b&255;out.append("0123456789abcdef".charAt(x>>>4)).append("0123456789abcdef".charAt(x&15));}return out.toString();}
`

export async function renderAndroidStaffProject(input: Parameters<typeof renderAndroidProject>[0]) {
  const spec = AppSpecSchema.parse(input.spec)
  if (spec.audience !== 'staff') throw Error('Staff template is staff-only.')
  const base = await renderAndroidProject(input)
  const files = { ...base.files }
  delete files['renegade-inputs.json']
  delete files['app/src/main/assets/fixture.json']
  const manifest = 'app/src/main/AndroidManifest.xml'
  files[manifest] = Buffer.from(
    files[manifest]
      .toString()
      .replace(
        '  <application',
        '  <uses-permission android:name="android.permission.INTERNET"/>\n  <application',
      )
      .replace('android:exported="true"', 'android:exported="true" android:launchMode="singleTop"')
      .replace(/^.*android:autoVerify="true".*\n/m, ''),
  )
  const root = 'app/src/main/java/org/renegade/nativeapp/'
  files[root + 'MainActivity.java'] = Buffer.from(staffActivity)
  files[root + 'StaffSession.java'] = Buffer.from(staffSessionSource())
  files[root + 'ReaderPkce.java'] = Buffer.from(readerPkceJava)
  const entries = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }))
  const digest = sha(canonicalAppJSON(entries))
  files['renegade-inputs.json'] = Buffer.from(
    canonicalAppJSON({
      template: 'android-native-staff-v1',
      specDigest: base.specDigest,
      digest,
      files: entries,
    }) + '\n',
  )
  return { files, digest, specDigest: base.specDigest }
}

const staffActivity = String.raw`package org.renegade.nativeapp;
import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.view.WindowManager;
import android.widget.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.UUID;
import java.util.Iterator;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.*;

public final class MainActivity extends Activity {
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private final AtomicInteger generation=new AtomicInteger();
    private StaffSession session;
    private JSONObject spec;
    private LinearLayout body;
    private volatile boolean foreground=false;
    private boolean callbackPending=false;
    private String siteId,appId;
    private int revision;
    private AlertDialog confirmation;
    // Only opaque IDs, hashes and exact action metadata survive browser handoff in memory.
    private JSONObject pendingPublish;
    private JSONObject uncertainPublish;
    private static final int PICK_MEDIA=424;
    private int uploadEpoch;
    private long uploadMax;
    private String chosenSessionId,chosenSha;
    private long chosenSize;
    private UploadSelection selectedUpload;
    private Uri pendingPickedUri;
    private static final class UploadSelection {
        final Uri uri;final String filename,sha,key;final long size;final int epoch;volatile String id;
        UploadSelection(Uri u,String n,String h,long size,int epoch,String id){uri=u;filename=n;sha=h;this.size=size;this.epoch=epoch;this.id=id;key=UUID.randomUUID().toString();}
    }
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,WindowManager.LayoutParams.FLAG_SECURE);
        try(InputStream in=getAssets().open("app-spec.json");ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[2048];int n;
            while((n=in.read(b))!=-1){if(out.size()+n>65536)throw new IOException("Invalid app");out.write(b,0,n);}
            spec=new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));
            if(!"staff".equals(spec.getString("audience")))throw new IOException("Wrong audience");
            siteId=spec.getString("siteId");appId=spec.getString("appId");revision=spec.getInt("revision");
            session=new StaffSession(spec.getString("origin"),appId,spec.getString("androidId"));
            screen("Connect your staff account.");
        }catch(Exception e){screen("App configuration unavailable.");}
        handle(getIntent());
    }
    private void screen(String message){
        ScrollView scroll=new ScrollView(this);body=new LinearLayout(this);body.setOrientation(LinearLayout.VERTICAL);body.setPadding(24,24,24,24);scroll.addView(body);setContentView(scroll);
        TextView title=new TextView(this);title.setText("Staff dashboard");title.setTextSize(24);if(android.os.Build.VERSION.SDK_INT>=28)title.setAccessibilityHeading(true);body.addView(title);
        TextView detail=new TextView(this);detail.setText(message);detail.setTextSize(18);body.addView(detail);
    }
    private void button(String label,Runnable action){Button b=new Button(this);b.setText(label);b.setMinHeight(48);b.setOnClickListener(v->action.run());body.addView(b);}
    private void home(String message){
        screen(message);
        if(session==null)return;
        if(session.hasSession()){button("Refresh dashboard",this::refresh);button("Browse drafts",()->drafts(null,0));if(spec.optJSONArray("features")!=null&&spec.optJSONArray("features").toString().contains("\"moderation\""))button("Moderate rooms",()->moderationRooms(null,0));if(spec.optJSONArray("features")!=null&&spec.optJSONArray("features").toString().contains("\"media-upload\""))button("Upload media",this::uploadList);if(spec.optJSONArray("features")!=null&&spec.optJSONArray("features").toString().contains("\"job-actions\""))button("Media job controls",()->mediaJobs(null,0));button("Sign out",this::logout);}
        else button("Connect staff account",this::connect);
    }
    private void connect(){
        final int ticket=generation.incrementAndGet();screen("Opening secure sign-in...");
        io.execute(()->{try{String url=session.begin();runOnUiThread(()->{if(foreground&&generation.get()==ticket){home("Complete sign-in in your browser.");startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}});}catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket)home("Unable to connect. Try again.");});}});
    }
    private void handle(Intent intent){
        if(session==null||intent==null||intent.getDataString()==null||!session.isCallback(intent.getDataString()))return;
        String link=intent.getDataString();callbackPending=true;screen("Connecting...");
        io.execute(()->{boolean ok=false;try{ok=session.complete(link);}catch(Exception ignored){}final boolean connected=ok;runOnUiThread(()->{callbackPending=false;if(foreground){if(connected)refresh();else home("Sign-in expired or denied. Try again.");}});});
    }
    @Override protected void onNewIntent(Intent intent){super.onNewIntent(intent);setIntent(intent);handle(intent);}
    private void refresh(){
        final int ticket=generation.incrementAndGet();screen("Loading current permissions...");
        io.execute(()->{try{
            JSONObject dto=session.read("staff-dashboard","");
            JSONObject protocol=dto.getJSONObject("protocol");
            if(protocol.getInt("major")!=1||protocol.getInt("minor")!=0||!"staff".equals(dto.getString("audience"))||!siteId.equals(dto.getString("siteId"))||!appId.equals(dto.getString("appId"))||revision!=dto.getInt("specRevision")||dto.getInt("permissionRevision")<1)throw new IOException("Wrong scope");
            int drafts=dto.getJSONObject("counts").getInt("drafts");if(drafts<0)throw new IOException("Invalid count");
            runOnUiThread(()->{if(foreground&&generation.get()==ticket)home("Drafts: "+drafts+"\nCounts are read-only for this site.");});
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket)home("Dashboard unavailable. Check your connection or ask the site owner to review mobile access.");});}});
    }
    private boolean validScope(JSONObject dto,int epoch)throws Exception{
        JSONObject p=dto.getJSONObject("protocol");
        return p.getInt("major")==1&&p.getInt("minor")==0&&"staff".equals(dto.getString("audience"))&&siteId.equals(dto.getString("siteId"))&&appId.equals(dto.getString("appId"))&&revision==dto.getInt("specRevision")&&dto.getInt("permissionRevision")>0&&(epoch==0||epoch==dto.getInt("permissionRevision"));
    }
    private boolean validId(String id){return id!=null&&id.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");}
    private void line(String text){TextView v=new TextView(this);v.setText(text);v.setTextSize(16);v.setTextIsSelectable(true);body.addView(v);}
    private void openEditor(String id){if(validId(id))startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(spec.optString("origin")+"/admin/collections/content/"+id)));}
    private void drafts(String cursor,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading authorized drafts...");
        io.execute(()->{try{
            if(cursor!=null&&!cursor.matches("[A-Za-z0-9_-]{86}"))throw new IOException("Invalid page");
            String query=epoch>0?"permissionRevision="+epoch:"";
            if(cursor!=null)query+=(query.isEmpty()?"":"&")+"cursor="+cursor;
            JSONObject dto=session.read("staff-drafts",query);
            if(!validScope(dto,epoch))throw new IOException("Wrong scope");
            int current=dto.getInt("permissionRevision");JSONArray rows=dto.getJSONArray("drafts");
            if(rows.length()>20)throw new IOException("Invalid page");
            for(int i=0;i<rows.length();i++){JSONObject row=rows.getJSONObject(i);if(!validId(row.getString("id"))||row.getString("title").length()>200)throw new IOException("Invalid draft");}
            String next=dto.isNull("nextCursor")?null:dto.getString("nextCursor");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Current drafts on this site");
                for(int i=0;i<rows.length();i++){JSONObject row=rows.optJSONObject(i);String id=row.optString("id");button(row.optString("title")+" — "+row.optString("lifecycle"),()->review(id,current));}
                if(rows.length()==0)line("No available drafts on this page.");
                if(next!=null)button("Next page",()->drafts(next,current));
                button("Reload from first page",()->drafts(null,0));button("Dashboard",this::refresh);
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Draft access unavailable or changed.");button("Reload drafts",()->drafts(null,0));button("Dashboard",this::refresh);}});}});
    }
    // Only a deliberately narrow plain-paragraph subset can be fully presented
    // here. Any rich/unknown node, formatting or extra field requires web review.
    private boolean fields(JSONObject value,String... names){
        for(Iterator<String> it=value.keys();it.hasNext();)if(!Arrays.asList(names).contains(it.next()))return false;
        return true;
    }
    private boolean defaults(JSONObject node){
        return node.optInt("indent",0)==0&&node.optInt("textFormat",0)==0&&node.optString("textStyle","").isEmpty()&&
            (node.isNull("direction")||"ltr".equals(node.optString("direction")))&&
            (node.optString("format","").isEmpty()||"left".equals(node.optString("format"))||"start".equals(node.optString("format")));
    }
    private String plainDocument(JSONObject doc){
        try{
            if(doc==null||!fields(doc,"format","schemaVersion","document","canonicalHash","plainTextProjection","unknownNodePolicy")||
                !"payload-lexical".equals(doc.getString("format"))||doc.getInt("schemaVersion")!=1||!"preserve".equals(doc.getString("unknownNodePolicy")))return null;
            JSONObject tree=doc.getJSONObject("document");
            if(!fields(tree,"root"))return null;
            JSONObject root=tree.getJSONObject("root");
            if(!fields(root,"type","version","children","direction","format","indent")||!"root".equals(root.getString("type"))||root.getInt("version")!=1||!defaults(root))return null;
            JSONArray blocks=root.getJSONArray("children");
            StringBuilder render=new StringBuilder();StringBuilder projection=new StringBuilder();
            for(int i=0;i<blocks.length();i++){
                JSONObject block=blocks.getJSONObject(i);
                if(!fields(block,"type","version","children","direction","format","indent","textFormat","textStyle")||!"paragraph".equals(block.getString("type"))||block.getInt("version")!=1||!defaults(block))return null;
                if(i>0)render.append("\n\n");
                JSONArray children=block.getJSONArray("children");
                for(int j=0;j<children.length();j++){
                    JSONObject node=children.getJSONObject(j);
                    if(!fields(node,"type","version","text","format","detail","mode","style")||!"text".equals(node.getString("type"))||node.getInt("version")!=1||
                        node.optInt("format",0)!=0||node.optInt("detail",0)!=0||!"normal".equals(node.optString("mode","normal"))||!node.optString("style","").isEmpty())return null;
                    if(!(node.get("text") instanceof String))return null;
                    String text=node.getString("text");
                    // Reject bidi/control characters and nonstandard Unicode spacing,
                    // not a visibly different rendering of the reviewed source.
                    for(int offset=0;offset<text.length();){int cp=text.codePointAt(offset);int cat=Character.getType(cp);if((cat==Character.CONTROL||cat==Character.FORMAT||cat==Character.SURROGATE||cat==Character.PRIVATE_USE||cat==Character.UNASSIGNED)&&cp!=10&&cp!=9)return null;offset+=Character.charCount(cp);}
                    render.append(text);projection.append(text).append(' ');
                    if(render.length()>32768)return null;
                }
            }
            if(!projection.toString().replaceAll("\\s+"," ").trim().equals(doc.getString("plainTextProjection")))return null;
            return render.toString();
        }catch(Exception error){return null;}
    }
    private JSONObject command(JSONObject dto,String action)throws Exception{
        if(!validId(dto.getString("revisionId"))||!dto.getString("reviewDigest").matches("[0-9a-f]{64}"))throw new IOException("Invalid review");
        return new JSONObject().put("action",action).put("articleId",dto.getString("id")).put("specRevision",revision)
            .put("permissionRevision",dto.getInt("permissionRevision")).put("revisionId",dto.getString("revisionId"))
            .put("revisionHash",dto.getString("revisionHash")).put("reviewDigest",dto.getString("reviewDigest"))
            .put("idempotencyKey",UUID.randomUUID().toString());
    }
    private void confirm(String path,JSONObject reviewed,String action,String decision){
        try{
            JSONObject cmd=command(reviewed,action);
            if("proposal-decide".equals(action)){
                cmd.put("proposalId",reviewed.getJSONObject("proposal").getString("id")).put("proposalDigest",reviewed.getString("proposalDigest")).put("decision",decision);
            }
            String label=decision!=null?decision:action;
            confirmation=new AlertDialog.Builder(this).setTitle("Confirm "+label).setMessage("Apply this decision to the exact reviewed revision? This will not publish the article.")
                .setNegativeButton("Cancel",(d,w)->{}).setPositiveButton("Confirm",(d,w)->performDecision(path,cmd)).create();
            confirmation.show();
        }catch(Exception error){screen("Review is no longer valid.");button("Reload drafts",()->drafts(null,0));}
    }
    private void performDecision(String path,JSONObject cmd){
        final int ticket=generation.incrementAndGet();screen("Verifying and applying your decision...");
        io.execute(()->{
            if(!foreground||generation.get()!=ticket)return;
            String id=cmd.optString("articleId");int epoch=cmd.optInt("permissionRevision");
            try{
                JSONObject result=session.write(path,cmd);
                if(!validScope(result,epoch)||!id.equals(result.getString("id"))||
                    ("proposal-decide".equals(cmd.optString("action"))?
                    !cmd.getString("proposalId").equals(result.getString("proposalId"))||!cmd.getString("decision").equals(result.getString("decision")):
                    !cmd.getString("revisionId").equals(result.getString("revisionId"))||!cmd.getString("action").equals(result.getString("action"))))
                    throw new IOException("Unconfirmed receipt");
                runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Decision recorded. Live publication unchanged.");button("Reload revision",()->review(id,epoch));button("Back to drafts",()->drafts(null,0));}});
            }catch(StaffSession.HttpFailure e){
                runOnUiThread(()->{if(foreground&&generation.get()==ticket){if(e.status>=500||e.status==429){screen("Decision receipt not confirmed.");button("Retry same request",()->performDecision(path,cmd));}else screen("Decision refused or access changed. Review the current revision.");button("Reload drafts",()->drafts(null,0));}});
            }catch(Exception e){
                runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Decision receipt not confirmed. Retry the exact same request or reload.");button("Retry same request",()->performDecision(path,cmd));button("Reload drafts",()->drafts(null,0));}});
            }
        });
    }
    private boolean matchesPublish(JSONObject dto){
        return pendingPublish!=null&&pendingPublish.optString("articleId").equals(dto.optString("id"))&&
            pendingPublish.optInt("permissionRevision")==dto.optInt("permissionRevision")&&
            pendingPublish.optString("revisionId").equals(dto.optString("revisionId"))&&
            pendingPublish.optString("revisionHash").equals(dto.optString("revisionHash"))&&
            pendingPublish.optString("reviewDigest").equals(dto.optString("reviewDigest"));
    }
    private void preparePublish(JSONObject dto){
        try{
            final JSONObject cmd=command(dto,"publish-prepare");
            confirmation=new AlertDialog.Builder(this).setTitle("Verify publication")
                .setMessage("Open the secure browser and confirm this exact approved revision with a fresh passkey. This will not publish it.")
                .setNegativeButton("Cancel",(d,w)->{}).setPositiveButton("Continue",(d,w)->requestPublishIntent(cmd)).create();
            confirmation.show();
        }catch(Exception e){home("Revision changed. Reload drafts.");}
    }
    private void requestPublishIntent(JSONObject cmd){
        final int ticket=generation.incrementAndGet();screen("Preparing secure publication...");
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket)return;
            JSONObject result=session.write("staff-editorial",cmd);
            String intent=result.getString("intentId");
            if(!validScope(result,cmd.getInt("permissionRevision"))||!cmd.getString("articleId").equals(result.getString("id"))||
                !cmd.getString("revisionId").equals(result.getString("revisionId"))||!validId(intent))throw new IOException("Wrong intent");
            String next="/api/native/v1/staff/"+appId+"/publish-confirm?intent="+intent;
            String url=spec.getString("origin")+"/login?reason=signin-required&next="+Uri.encode(next);
            if(!Uri.parse(url).equals(Uri.parse(result.getString("browserUrl"))))throw new IOException("Wrong confirmation origin");
            JSONObject pending=new JSONObject(cmd.toString()).put("intentId",intent);
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                pendingPublish=pending;uncertainPublish=null;
                screen("Complete passkey confirmation in your browser. Return here to review and publish.");
                button("Reopen confirmation",()->startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url))));
                button("Cancel publication",()->{pendingPublish=null;drafts(null,0);});
                startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Publication preparation was not confirmed.");button("Retry the same preparation",()->requestPublishIntent(cmd));button("Back to drafts",()->drafts(null,0));}});}});
    }
    private void confirmPublish(JSONObject dto){
        if(!matchesPublish(dto)){pendingPublish=null;home("Revision changed. Reload drafts.");return;}
        try{
            final JSONObject cmd=command(dto,"publish").put("intentId",pendingPublish.getString("intentId"));
            confirmation=new AlertDialog.Builder(this).setTitle("Publish this exact revision?")
                .setMessage("This makes the reviewed revision live. The browser passkey confirmation must already be complete.")
                .setNegativeButton("Cancel",(d,w)->{}).setPositiveButton("Publish",(d,w)->performPublish(cmd)).create();
            confirmation.show();
        }catch(Exception e){home("Publication unavailable.");}
    }
    private void performPublish(JSONObject cmd){
        uncertainPublish=cmd;
        final int ticket=generation.incrementAndGet();screen("Checking confirmation and publishing...");
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket)return;
            JSONObject result=session.write("staff-editorial",cmd);
            if(!validScope(result,cmd.getInt("permissionRevision"))||!cmd.getString("articleId").equals(result.getString("id"))||
                !cmd.getString("revisionId").equals(result.getString("publicRevisionId"))||
                !"published".equals(result.getString("workflowStatus"))||!"publish".equals(result.getString("action")))throw new IOException("Unconfirmed publication receipt");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;pendingPublish=null;uncertainPublish=null;
                screen("Publication confirmed.");button("Back to drafts",()->drafts(null,0));});
        }catch(StaffSession.HttpFailure e){runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
            if(e.status==428){uncertainPublish=null;screen("A new passkey confirmation is required or expired.");button("Review again",()->review(cmd.optString("articleId"),cmd.optInt("permissionRevision")));button("Start over",()->{pendingPublish=null;drafts(null,0);});}
            else if(e.status==409||e.status==404||e.status==403){pendingPublish=null;uncertainPublish=null;home("Publication refused. Reload current permissions and revision.");}
            else{screen("Publication receipt unconfirmed.");button("Retry exact publication request",()->performPublish(cmd));button("Cancel retry",()->{pendingPublish=null;uncertainPublish=null;drafts(null,0);});}
        });}catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Publication receipt unconfirmed.");button("Retry exact publication request",()->performPublish(cmd));button("Cancel retry",()->{pendingPublish=null;uncertainPublish=null;drafts(null,0);});}});}});
    }
    private void review(String id,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading current revision...");
        io.execute(()->{try{
            if(!validId(id))throw new IOException("Invalid article");
            JSONObject dto=session.read("staff-editorial","id="+id+"&permissionRevision="+epoch);
            if(!validScope(dto,epoch)||!id.equals(dto.getString("id"))||!validId(dto.getString("revisionId")))throw new IOException("Wrong revision");
            JSONArray actions=dto.getJSONArray("actions");boolean proposals=false;
            for(int i=0;i<actions.length();i++)if("proposal-read".equals(actions.optString(i)))proposals=true;
            final boolean canBrowse=proposals;
            String exact=dto.optBoolean("bodyAvailable")?plainDocument(dto.optJSONObject("document")):null;
            final boolean canSubmit=exact!=null&&actions.toString().contains("\"submit\"")&&("draft".equals(dto.optString("workflowStatus"))||"updated".equals(dto.optString("workflowStatus"))||"rejected".equals(dto.optString("workflowStatus"))||"changes-requested".equals(dto.optString("workflowStatus")));
            final boolean canPublish=exact!=null&&actions.toString().contains("\"publish\"")&&"approved".equals(dto.optString("workflowStatus"));
            final boolean canApprove=exact!=null&&actions.toString().contains("\"approve\"")&&"review".equals(dto.optString("workflowStatus"));
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen(dto.optString("title")+" — "+dto.optString("workflowStatus"));
                line("Revision: "+dto.optString("revisionId")+"\nHash: "+dto.optString("revisionHash"));
                if(exact!=null)line("Complete plain-paragraph draft:\n"+exact);else if(dto.optBoolean("bodyAvailable"))line("Text preview only:\n"+dto.optString("body"));
                else line("This draft is too large or unavailable for native preview.");
                if(canSubmit)button("Submit for review",()->confirm("staff-editorial",dto,"submit",null));
                if(canApprove)button("Approve reviewed draft",()->confirm("staff-editorial",dto,"approve",null));
                if(pendingPublish!=null&&!matchesPublish(dto)){pendingPublish=null;line("The prior publication intent is no longer valid.");}
                if(canPublish){
                    if(matchesPublish(dto)){button("Publish reviewed revision",()->confirmPublish(dto));button("Cancel confirmation",()->{pendingPublish=null;review(id,epoch);});}
                    else button("Verify publication with passkey",()->preparePublish(dto));
                }
                line("Use the full CMS editor to review layout, graphics, citations or unsupported rich content.");
                if(canBrowse)button("Change proposals",()->proposals(id,epoch));
                button("Open CMS editor",()->openEditor(id));button("Refresh review",()->review(id,epoch));button("Back to drafts",()->drafts(null,0));
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Revision unavailable. Reload current access.");button("Back to drafts",()->drafts(null,0));}});}});
    }
    private void proposals(String id,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading change proposals...");
        io.execute(()->{try{
            JSONObject dto=session.read("staff-proposals","id="+id+"&permissionRevision="+epoch);
            if(!validScope(dto,epoch)||!id.equals(dto.getString("id")))throw new IOException("Wrong scope");
            JSONArray rows=dto.getJSONArray("proposals");if(rows.length()>20)throw new IOException("Invalid proposal list");
            for(int i=0;i<rows.length();i++)if(!validId(rows.getJSONObject(i).getString("id")))throw new IOException("Invalid proposal");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Recent change proposals");
                for(int i=0;i<rows.length();i++){JSONObject row=rows.optJSONObject(i);String proposal=row.optString("id");button(row.optString("status")+" — "+proposal,()->proposal(id,proposal,epoch));}
                if(rows.length()==0)line("No proposals on this page.");
                if(dto.optBoolean("hasMore"))line("Additional proposals are available in the CMS editor.");
                button("Open CMS editor",()->openEditor(id));button("Back to revision",()->review(id,epoch));
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Proposals unavailable.");button("Back to drafts",()->drafts(null,0));}});}});
    }
    private void proposal(String id,String proposalId,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading current proposal...");
        io.execute(()->{try{
            JSONObject dto=session.read("staff-proposals","id="+id+"&permissionRevision="+epoch+"&proposalId="+proposalId);
            JSONObject row=dto.getJSONObject("proposal");
            if(!validScope(dto,epoch)||!id.equals(dto.getString("id"))||!proposalId.equals(row.getString("id")))throw new IOException("Wrong proposal");
            JSONObject base=session.read("staff-editorial","id="+id+"&permissionRevision="+epoch);
            if(!validScope(base,epoch)||!id.equals(base.getString("id"))||!dto.getString("reviewDigest").equals(base.getString("reviewDigest")))throw new IOException("Current draft changed");
            String before=plainDocument(base.optJSONObject("document")),after=plainDocument(row.optJSONObject("document"));
            final boolean canDecide=dto.optBoolean("canDecide")&&before!=null&&after!=null&&dto.optBoolean("reviewAvailable");
            StringBuilder diff=new StringBuilder();
            if(dto.optBoolean("reviewAvailable")){
                JSONArray changes=row.getJSONArray("diff");
                for(int i=0;i<changes.length();i++){JSONObject c=changes.getJSONObject(i);diff.append(c.getString("kind")).append("\n");if(!c.isNull("before"))diff.append("Before: ").append(c.getString("before")).append("\n");if(!c.isNull("after"))diff.append("After: ").append(c.getString("after")).append("\n");}
            }
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Change proposal — "+row.optString("status"));line("Proposal: "+proposalId+"\nBase revision: "+row.optString("base_revision_id"));
                if(dto.optBoolean("reviewAvailable"))line("Text diff only:\n"+diff.toString());else line("Full review is unavailable on this device.");
                if(canDecide){line("Complete original paragraphs:\n"+before);line("Complete proposed paragraphs:\n"+after);button("Accept proposal",()->confirm("staff-proposals",dto,"proposal-decide","accepted"));button("Reject proposal",()->confirm("staff-proposals",dto,"proposal-decide","rejected"));}
                else line("Decide in the full CMS editor; text alone does not show all layout or media changes.");
                button("Open CMS editor",()->openEditor(id));button("Back to proposals",()->proposals(id,epoch));
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Proposal unavailable.");button("Back to drafts",()->drafts(null,0));}});}});
    }
    private String moderationQuery(String room,int epoch,int after){
        String q="roomId="+room+"&permissionRevision="+epoch;
        return after>0?q+"&afterSequence="+after:q;
    }
    private void moderationRooms(String cursor,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading rooms you can moderate...");
        io.execute(()->{try{
            String q=epoch>0?"permissionRevision="+epoch:"";
            if(cursor!=null){if(!validId(cursor)||epoch<1)throw new IOException("Invalid room page");q+="&after="+cursor;}
            JSONObject dto=session.read("staff-moderation",q);
            if(!validScope(dto,epoch))throw new IOException("Wrong room scope");
            int current=dto.getInt("permissionRevision");JSONArray rooms=dto.getJSONArray("rooms");
            if(rooms.length()>20)throw new IOException("Invalid room page");
            for(int i=0;i<rooms.length();i++)if(!validId(rooms.getJSONObject(i).getString("id")))throw new IOException("Invalid room");
            String next=dto.isNull("nextCursor")?null:dto.getString("nextCursor");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Rooms you are authorized to moderate");
                for(int i=0;i<rooms.length();i++){JSONObject room=rooms.optJSONObject(i);button(room.optString("title"),()->moderationRoom(room.optString("id"),current,0));}
                if(rooms.length()==0)line("No manageable rooms on this page.");
                if(next!=null)button("Next rooms",()->moderationRooms(next,current));
                button("Reload rooms",()->moderationRooms(null,0));button("Dashboard",this::refresh);
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){home("Moderation access unavailable. Ask the owner to review the mobile grant and your room role.");}});}});
    }
    private void moderationRoom(String roomId,int epoch,int after){
        final int ticket=generation.incrementAndGet();screen("Loading current room moderation review...");
        io.execute(()->{try{
            if(!validId(roomId))throw new IOException("Invalid room");
            JSONObject dto=session.read("staff-moderation",moderationQuery(roomId,epoch,after));
            if(!validScope(dto,epoch)||!roomId.equals(dto.getJSONObject("room").getString("id")))throw new IOException("Wrong room");
            JSONArray messages=dto.getJSONArray("messages"),speakers=dto.getJSONArray("speakerRequests");
            if(messages.length()>20||speakers.length()>20)throw new IOException("Invalid review window");
            int next=dto.isNull("nextSequence")?0:dto.getInt("nextSequence");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Moderation — "+dto.optJSONObject("room").optString("title"));
                for(int i=0;i<messages.length();i++){
                    JSONObject m=messages.optJSONObject(i);if(m==null||!validId(m.optString("id")))continue;
                    line("Message "+m.optInt("sequence")+" (source shown as plain text):\n"+m.optString("bodyHtml"));
                    JSONArray attachments=m.optJSONArray("attachments");if(attachments!=null&&attachments.length()>0)line("Attachment metadata (files not opened): "+attachments.toString());
                    moderationButtons(roomId,epoch,m,m.optString("id"),false);
                }
                for(int i=0;i<speakers.length();i++){
                    JSONObject r=speakers.optJSONObject(i);if(r==null||!validId(r.optString("id")))continue;
                    line("Speaker request: "+r.optString("id")+" at "+r.optString("requestedAt"));
                    moderationButtons(roomId,epoch,r,r.optString("id"),true);
                }
                if(messages.length()==0&&speakers.length()==0)line("No reviewable messages or speaker requests here.");
                if(next>0)button("Next messages",()->moderationRoom(roomId,epoch,next));
                button("Reload current room",()->moderationRoom(roomId,epoch,after));button("Back to rooms",()->moderationRooms(null,0));
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Room access changed or review is unavailable.");button("Back to rooms",()->moderationRooms(null,0));}});}});
    }
    private void moderationButtons(String roomId,int epoch,JSONObject target,String id,boolean speaker){
        JSONArray decisions=target.optJSONArray("decisions");if(decisions==null||decisions.length()>5)return;
        for(int i=0;i<decisions.length();i++){
            JSONObject d=decisions.optJSONObject(i);if(d==null)continue;
            String decision=d.optString("decision"),digest=d.optString("reviewDigest");
            if(!digest.matches("[0-9a-f]{64}")||!(speaker?decision.matches("approve-speaker|decline-speaker"):decision.matches("pin|unpin|remove")))continue;
            button(decision.replace('-',' '),()->confirmModeration(roomId,epoch,id,decision,digest));
        }
    }
    private void confirmModeration(String roomId,int epoch,String target,String decision,String digest){
        EditText reason=new EditText(this);reason.setHint("Private moderation reason");reason.setContentDescription("Private moderation reason, required");
        reason.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(500)});
        confirmation=new AlertDialog.Builder(this).setTitle("Confirm "+decision.replace('-',' '))
            .setMessage("This acts only on the reviewed room target. Enter a reason for the private moderation audit.")
            .setView(reason).setNegativeButton("Cancel",(d,w)->{}).setPositiveButton("Confirm",null).create();
        confirmation.setOnShowListener(d->confirmation.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String value=reason.getText().toString().trim();if(value.isEmpty()||value.length()>500){reason.setError("Enter a reason of 1–500 characters.");return;}
            try{
                JSONObject cmd=new JSONObject().put("action","decide").put("specRevision",revision).put("permissionRevision",epoch)
                    .put("roomId",roomId).put("targetId",target).put("decision",decision).put("reviewDigest",digest).put("reason",value).put("idempotencyKey",UUID.randomUUID().toString());
                confirmation.dismiss();performModeration(cmd);
            }catch(Exception ignored){reason.setError("Review unavailable. Cancel and reload.");}
        }));confirmation.show();
    }
    private void performModeration(JSONObject cmd){
        final int ticket=generation.incrementAndGet();screen("Checking the current room and applying moderation...");
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket)return;
            JSONObject result=session.write("staff-moderation",cmd);
            if(!validScope(result,cmd.getInt("permissionRevision"))||!cmd.getString("roomId").equals(result.getString("roomId"))||
                !cmd.getString("targetId").equals(result.getString("targetId"))||!cmd.getString("decision").equals(result.getString("decision"))||!validId(result.getString("auditId")))throw new IOException("Unconfirmed moderation receipt");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;screen("Moderation recorded in the private audit.");button("Reload room",()->moderationRoom(cmd.optString("roomId"),cmd.optInt("permissionRevision"),0));});
        }catch(StaffSession.HttpFailure e){runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
            if(e.status>=500||e.status==429){screen("Moderation receipt unconfirmed.");button("Retry exact request",()->performModeration(cmd));}
            else screen("Moderation refused. Reload the current room and permissions.");
            button("Reload rooms",()->moderationRooms(null,0));});}
        catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Moderation receipt unconfirmed.");button("Retry exact request",()->performModeration(cmd));button("Reload rooms",()->moderationRooms(null,0));}});}});
    }
    private void uploadList(){
        final int ticket=generation.incrementAndGet();screen("Loading current upload access...");
        io.execute(()->{try{
            JSONObject dto=session.read("staff-upload","");
            if(!validScope(dto,0))throw new IOException("Wrong upload scope");
            int epoch=dto.getInt("permissionRevision");long max=dto.getLong("maxUploadBytes");JSONArray items=dto.getJSONArray("uploads");
            if(max<=0||max>8L*1024*1024*512||items.length()>10)throw new IOException("Invalid upload limits");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                uploadEpoch=epoch;uploadMax=max;screen("Upload media into this site's Media Library");
                line("Choose a file. The original stays on your device. Upload only while this app is active.");
                button("Choose a new file",()->chooseUpload(null,null,0));
                if(selectedUpload!=null&&selectedUpload.epoch==epoch)button("Resume selected file",()->reviewSelected(selectedUpload));
                for(int i=0;i<items.length();i++){JSONObject row=items.optJSONObject(i);if(row==null)continue;
                    String id=row.optString("upload_id"),hash=row.optString("expected_sha");long size=row.optLong("expected_size");
                    if(validId(id)&&hash.matches("sha256:[0-9a-f]{64}")&&size>0&&size<=max)
                        button("Reselect and resume "+row.optString("filename"),()->chooseUpload(id,hash,size));
                }
                line("After sign-out or app process restart, this device session may no longer be available. Reselect the original if its upload is listed.");
                button("Dashboard",this::refresh);
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){home("Media upload access is unavailable. Check the site owner's current mobile grant.");}});}});
    }
    private void chooseUpload(String id,String sha,long size){
        chosenSessionId=id;chosenSha=sha;chosenSize=size;
        Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT);pick.addCategory(Intent.CATEGORY_OPENABLE);pick.setType("*/*");
        pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(pick,PICK_MEDIA);
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=PICK_MEDIA)return;
        if(result!=RESULT_OK||data==null||data.getData()==null){if(foreground)uploadList();return;}
        Uri uri=data.getData();if(!"content".equals(uri.getScheme())){home("Choose a file through your device file picker.");return;}
        if(foreground)inspectSelected(uri,chosenSessionId,chosenSha,chosenSize);else pendingPickedUri=uri;
    }
    private String fileName(Uri uri){
        try(android.database.Cursor c=getContentResolver().query(uri,new String[]{android.provider.OpenableColumns.DISPLAY_NAME},null,null,null)){
            if(c!=null&&c.moveToFirst()){String n=c.getString(0);if(n!=null&&!n.isEmpty())return n;}
        }catch(Exception ignored){}
        return "selected-media";
    }
    private long digestFile(Uri uri,long max,int ticket,java.security.MessageDigest digest)throws Exception{
        long size=0;byte[] block=new byte[64*1024];
        try(InputStream in=getContentResolver().openInputStream(uri)){
            if(in==null)throw new IOException("File unavailable");int n,emptyReads=0;
            while((n=in.read(block))!=-1){
                if(!foreground||generation.get()!=ticket)throw new IOException("Inspection paused");
                if(n==0){if(++emptyReads>3)throw new IOException("File read stalled");continue;}emptyReads=0;size+=n;if(size>max)throw new IOException("File exceeds upload limit");digest.update(block,0,n);
            }
        }finally{Arrays.fill(block,(byte)0);}
        if(size<1)throw new IOException("Empty file");return size;
    }
    private void inspectSelected(Uri uri,String existing,String expectedHash,long expectedSize){
        final int ticket=generation.incrementAndGet();final int epoch=uploadEpoch;final long max=uploadMax;screen("Checking selected file size and checksum...");
        io.execute(()->{try{
            if(max<=0||epoch<1)throw new IOException("Reload upload access");
            java.security.MessageDigest digest=java.security.MessageDigest.getInstance("SHA-256");
            long size=digestFile(uri,max,ticket,digest);String hash="sha256:"+StaffSession.hex(digest.digest());
            if(existing!=null&&(!hash.equals(expectedHash)||size!=expectedSize))throw new IOException("Select the same original file");
            String name=fileName(uri).replace('\\','_').replace('/','_').replaceAll("\\p{Cntrl}","_").trim();
            if(name.isEmpty())name="selected-media";if(name.length()>255)name=name.substring(0,255);
            final UploadSelection chosen=new UploadSelection(uri,name,hash,size,epoch,existing);
            runOnUiThread(()->{if(foreground&&generation.get()==ticket){selectedUpload=chosen;reviewSelected(chosen);}});
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Unable to use this file. Check the size or reselect the exact original.");button("Back to uploads",this::uploadList);}});}});
    }
    private void reviewSelected(UploadSelection selection){
        screen("Review upload");line(selection.filename+"\n"+selection.size+" bytes\n"+selection.sha);
        line("The file is not sent until you continue. You can pause, retry and resume only authorized missing chunks.");
        button(selection.id==null?"Start upload":"Resume upload",()->transferUpload(selection));
        if(selection.id!=null)button("Cancel incomplete upload",()->confirmCancelUpload(selection));
        button("Back to uploads",this::uploadList);
    }
    private JSONObject verifiedUpload(JSONObject dto,UploadSelection selection)throws Exception{
        if(!validScope(dto,selection.epoch))throw new IOException("Upload permission changed");
        JSONObject state=dto.getJSONObject("session");String id=state.getString("id");
        if(!validId(id)||(selection.id!=null&&!selection.id.equals(id))||state.getLong("expectedSize")!=selection.size)throw new IOException("Wrong upload session");
        long chunk=state.getLong("chunkSize");JSONArray chunks=state.getJSONArray("receivedChunks");
        if(chunk<1||chunk>8*1024*1024||chunks.length()>512||(selection.size+chunk-1)/chunk>512)throw new IOException("Invalid progress");
        long received=0;java.util.HashSet<Integer> seen=new java.util.HashSet<>();
        for(int i=0;i<chunks.length();i++){int n=chunks.getInt(i);long start=(long)n*chunk;if(n<0||start>=selection.size||!seen.add(n))throw new IOException("Invalid chunk index");received+=Math.min(chunk,selection.size-start);}
        if(received!=state.getLong("receivedBytes"))throw new IOException("Inconsistent upload progress");
        selection.id=id;return state;
    }
    private void transferUpload(UploadSelection selection){
        final int ticket=generation.incrementAndGet();screen("Checking upload permission and original file...");
        button("Pause upload",()->{generation.incrementAndGet();reviewSelected(selection);});
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket)return;
            java.security.MessageDigest digest=java.security.MessageDigest.getInstance("SHA-256");
            if(digestFile(selection.uri,uploadMax,ticket,digest)!=selection.size||!selection.sha.equals("sha256:"+StaffSession.hex(digest.digest())))throw new IOException("Original file changed");
            if(!foreground||generation.get()!=ticket)return;
            JSONObject dto;
            if(selection.id==null){
                String title=selection.filename.length()>180?selection.filename.substring(0,180):selection.filename;
                JSONObject command=new JSONObject().put("action","create").put("specRevision",revision).put("permissionRevision",selection.epoch).put("idempotencyKey",selection.key).put("filename",selection.filename).put("title",title).put("size",selection.size).put("checksum",selection.sha);
                dto=session.write("staff-upload",command);
            }else dto=session.read("staff-upload","uploadId="+selection.id+"&permissionRevision="+selection.epoch);
            JSONObject state=verifiedUpload(dto,selection);
            if(!foreground||generation.get()!=ticket)return;
            if("completed".equals(state.getString("state"))){uploadSuccess(state,selection,ticket);return;}
            if(!state.getString("state").matches("open|failed|finalizing"))throw new IOException("Upload unavailable");
            int chunk=state.getInt("chunkSize");java.util.HashSet<Integer> received=new java.util.HashSet<>();JSONArray done=state.getJSONArray("receivedChunks");
            for(int i=0;i<done.length();i++)received.add(done.getInt(i));
            try(InputStream in=getContentResolver().openInputStream(selection.uri)){
                if(in==null)throw new IOException("File unavailable");
                for(int index=0;index<(selection.size+chunk-1)/chunk;index++){
                    if(!foreground||generation.get()!=ticket)return;
                    long start=(long)index*chunk;int length=(int)Math.min(chunk,selection.size-start);byte[] bytes=new byte[length];
                    try{
                        int offset=0,emptyReads=0;while(offset<length){int n=in.read(bytes,offset,length-offset);if(n<0)throw new IOException("Original file changed");if(n==0){if(++emptyReads>3)throw new IOException("File read stalled");continue;}emptyReads=0;offset+=n;}
                        if(!foreground||generation.get()!=ticket)return;
                        if(!received.contains(index)){
                            JSONObject ack=session.uploadChunk(selection.id,selection.epoch,index,start,selection.size,bytes);
                            JSONObject verified=verifiedUpload(ack,selection);JSONArray reported=verified.getJSONArray("receivedChunks");
                            boolean found=false;for(int j=0;j<reported.length();j++)if(reported.getInt(j)==index)found=true;
                            if(!found)throw new IOException("Chunk receipt unconfirmed");
                            final long count=verified.getLong("receivedBytes");
                            runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Uploaded "+count+" of "+selection.size+" bytes.");button("Pause upload",()->{generation.incrementAndGet();reviewSelected(selection);});}});
                        }
                    }finally{Arrays.fill(bytes,(byte)0);}
                }
                if(in.read()!=-1)throw new IOException("Original file changed");
            }
            if(!foreground||generation.get()!=ticket)return;
            JSONObject command=new JSONObject().put("action","finalize").put("uploadId",selection.id).put("specRevision",revision).put("permissionRevision",selection.epoch).put("idempotencyKey",selection.id+":finalize");
            JSONObject result=session.write("staff-upload",command);JSONObject finalState=verifiedUpload(result,selection);
            uploadSuccess(finalState,selection,ticket);
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Upload paused or receipt unconfirmed. Recheck the same original and resume authorized missing chunks.");button("Resume same upload",()->transferUpload(selection));button("Back to uploads",this::uploadList);}});}});
    }
    private void uploadSuccess(JSONObject state,UploadSelection selection,int ticket)throws Exception{
        if(!"completed".equals(state.getString("state"))||!validId(state.optString("assetId"))||state.getLong("receivedBytes")!=selection.size)throw new IOException("Media Library receipt unconfirmed");
        runOnUiThread(()->{if(foreground&&generation.get()==ticket){selectedUpload=null;screen("Upload complete. Your original is now in this site's Media Library.");String assetId=state.optString("assetId");button("Open Media Library asset",()->startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(spec.optString("origin")+"/admin/collections/media-assets/"+assetId))));button("Upload another",this::uploadList);button("Dashboard",this::refresh);}});
    }
    private void confirmCancelUpload(UploadSelection selection){
        confirmation=new AlertDialog.Builder(this).setTitle("Cancel incomplete upload?").setMessage("Only the incomplete staged upload is cancelled. The original file on your device is untouched.")
            .setNegativeButton("Keep upload",(d,w)->{}).setPositiveButton("Cancel upload",(d,w)->cancelSelectedUpload(selection)).create();confirmation.show();
    }
    private void cancelSelectedUpload(UploadSelection selection){
        final int ticket=generation.incrementAndGet();screen("Cancelling staged upload...");
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket||selection.id==null)return;
            JSONObject cmd=new JSONObject().put("action","cancel").put("uploadId",selection.id).put("specRevision",revision).put("permissionRevision",selection.epoch).put("idempotencyKey",selection.id+":cancel");
            JSONObject state=verifiedUpload(session.write("staff-upload",cmd),selection);
            if(!"cancelled".equals(state.getString("state")))throw new IOException("Cancellation unconfirmed");
            runOnUiThread(()->{if(foreground&&generation.get()==ticket){selectedUpload=null;screen("Incomplete upload cancelled. Your source file is untouched.");button("Back to uploads",this::uploadList);}});
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Cancellation not confirmed. Reload progress or retry.");button("Retry cancellation",()->cancelSelectedUpload(selection));button("Back to uploads",this::uploadList);}});}});
    }
    private void mediaJobs(String cursor,int epoch){
        final int ticket=generation.incrementAndGet();screen("Loading allowed local jobs...");
        io.execute(()->{try{
            String q=epoch>0?"permissionRevision="+epoch:"";
            if(cursor!=null){if(!validId(cursor)||epoch<1)throw new IOException("Invalid job page");q+="&after="+cursor;}
            JSONObject dto=session.read("staff-jobs",q);
            if(!validScope(dto,epoch))throw new IOException("Wrong job scope");
            int current=dto.getInt("permissionRevision");JSONArray jobs=dto.getJSONArray("jobs");
            if(jobs.length()>20)throw new IOException("Invalid job page");
            String next=dto.isNull("nextCursor")?null:dto.getString("nextCursor");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
                screen("Allowed local media jobs");line("Review a job before retrying or cancelling. Running handlers cannot be interrupted from this companion.");
                for(int i=0;i<jobs.length();i++){
                    JSONObject job=jobs.optJSONObject(i);if(job==null||!validId(job.optString("id")))continue;
                    JSONObject asset=job.optJSONObject("asset");if(asset==null||!validId(asset.optString("id")))continue;
                    String label=job.optString("task")+" — "+asset.optString("title")+" ("+job.optString("state")+")";
                    line(label+"; attempts "+job.optInt("attempts"));
                    JSONArray allowed=job.optJSONArray("decisions");if(allowed==null||allowed.length()>2)continue;
                    for(int j=0;j<allowed.length();j++){JSONObject d=allowed.optJSONObject(j);if(d==null)continue;String decision=d.optString("decision"),digest=d.optString("reviewDigest");
                        if(decision.matches("retry|cancel")&&digest.matches("[0-9a-f]{64}"))button(decision+" "+job.optString("task"),()->confirmJob(job.optString("id"),current,decision,digest,label));
                    }
                }
                if(jobs.length()==0)line("No allowed jobs on this page.");
                if(next!=null)button("Next jobs",()->mediaJobs(next,current));
                button("Reload jobs",()->mediaJobs(null,0));button("Dashboard",this::refresh);
            });
        }catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket)home("Job action access unavailable. Reload your permission or ask the owner.");});}});
    }
    private void confirmJob(String id,int epoch,String decision,String digest,String label){
        try{
            JSONObject cmd=new JSONObject().put("action","decide").put("specRevision",revision).put("permissionRevision",epoch).put("jobId",id).put("decision",decision).put("reviewDigest",digest).put("idempotencyKey",UUID.randomUUID().toString());
            String detail="retry".equals(decision)?"Requeue the exact failed job for the existing worker. This does not run it immediately.":"Cancel the exact queued job. A running handler cannot be interrupted.";
            confirmation=new AlertDialog.Builder(this).setTitle("Confirm "+decision).setMessage(label+"\n"+detail).setNegativeButton("Cancel",(d,w)->{}).setPositiveButton("Confirm",(d,w)->performJob(cmd)).create();confirmation.show();
        }catch(Exception e){home("Job review unavailable. Reload.");}
    }
    private void performJob(JSONObject cmd){
        final int ticket=generation.incrementAndGet();screen("Checking current job and permission...");
        io.execute(()->{try{
            if(!foreground||generation.get()!=ticket)return;
            JSONObject receipt=session.write("staff-jobs",cmd);
            if(!validScope(receipt,cmd.getInt("permissionRevision"))||!cmd.getString("jobId").equals(receipt.getString("id"))||!cmd.getString("decision").equals(receipt.getString("decision"))||!validId(receipt.getString("auditId"))||
                !("retry".equals(cmd.getString("decision"))?"queued":"cancelled").equals(receipt.getString("state")))throw new IOException("Job receipt unconfirmed");
            runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;screen("Job "+receipt.optString("state")+". Worker execution is tracked separately.");button("Reload jobs",()->mediaJobs(null,0));});
        }catch(StaffSession.HttpFailure e){runOnUiThread(()->{if(!foreground||generation.get()!=ticket)return;
            if(e.status>=500||e.status==429){screen("Job receipt unconfirmed.");button("Retry exact request",()->performJob(cmd));}
            else screen("Job or permission changed, or the worker is busy. Reload before deciding again.");
            button("Reload jobs",()->mediaJobs(null,0));});}
        catch(Exception e){runOnUiThread(()->{if(foreground&&generation.get()==ticket){screen("Job receipt unconfirmed.");button("Retry exact request",()->performJob(cmd));button("Reload jobs",()->mediaJobs(null,0));}});}});
    }
    private void logout(){
        pendingPublish=null;uncertainPublish=null;selectedUpload=null;pendingPickedUri=null;chosenSessionId=null;chosenSha=null;
        final int ticket=generation.incrementAndGet();screen("Signing out...");
        io.execute(()->{boolean revoked=session.logout();runOnUiThread(()->{if(foreground&&generation.get()==ticket)home(revoked?"Signed out.":"Local credentials cleared. Server revocation not confirmed.");});});
    }
    @Override protected void onStart(){super.onStart();foreground=true;if(!callbackPending){if(session!=null&&session.hasSession()){if(pendingPickedUri!=null){Uri picked=pendingPickedUri;pendingPickedUri=null;inspectSelected(picked,chosenSessionId,chosenSha,chosenSize);}else if(uncertainPublish!=null){JSONObject retry=uncertainPublish;screen("A publication receipt was not confirmed.");button("Retry exact publication request",()->performPublish(retry));button("Cancel retry",()->{pendingPublish=null;uncertainPublish=null;drafts(null,0);});}else if(pendingPublish!=null)review(pendingPublish.optString("articleId"),pendingPublish.optInt("permissionRevision"));else if(selectedUpload!=null)uploadList();else refresh();}else{pendingPublish=null;uncertainPublish=null;selectedUpload=null;pendingPickedUri=null;chosenSessionId=null;chosenSha=null;home("Connect your staff account.");}}}
    @Override protected void onStop(){foreground=false;generation.incrementAndGet();if(confirmation!=null){confirmation.dismiss();confirmation=null;}screen("Dashboard hidden while inactive.");super.onStop();}
    @Override protected void onDestroy(){generation.incrementAndGet();foreground=false;pendingPublish=null;uncertainPublish=null;selectedUpload=null;pendingPickedUri=null;chosenSessionId=null;chosenSha=null;if(session!=null)session.dispose();io.shutdownNow();super.onDestroy();}
}
`
