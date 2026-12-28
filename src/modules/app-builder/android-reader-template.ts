import { createHash } from 'node:crypto'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import { renderAndroidProject } from './android-template'
import { readerSessionJava, readerPkceJava } from './android-reader-session-template'
import { readerRangeJava, readerProtectedDataSourceJava } from './android-reader-range-template'
const sha = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')

/** APP-04 reader source variant. Does not replace APP-02 offline fixtures or
 * claim SDK compilation. Public cache plus memory-only member session source; keystore and device proof remain. */
export async function renderAndroidReaderProject(
  input: Parameters<typeof renderAndroidProject>[0],
) {
  const spec = AppSpecSchema.parse(input.spec)
  if (spec.audience !== 'reader') throw Error('Reader template is reader-only.')
  const base = await renderAndroidProject(input)
  const files = { ...base.files }
  delete files['renegade-inputs.json']
  const manifest = 'app/src/main/AndroidManifest.xml'
  files[manifest] = Buffer.from(
    files[manifest]
      .toString()
      .replace(
        '  <application',
        '  <uses-permission android:name="android.permission.INTERNET"/>\n  <application',
      )
      .replace('android:exported="true"', 'android:exported="true" android:launchMode="singleTop"'),
  )
  if (spec.features.includes('podcasts')) {
    files[manifest] = Buffer.from(
      files[manifest]
        .toString()
        .replace(
          '  <application',
          '  <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>\n  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"/>\n  <application',
        )
        .replace(
          '  </application>',
          '    <service android:name="org.renegade.nativeapp.ReaderAudioService" android:exported="false" android:foregroundServiceType="mediaPlayback"/>\n  </application>',
        ),
    )
  }
  files['app/src/main/java/org/renegade/nativeapp/MainActivity.java'] = Buffer.from(readerActivity)
  files['app/src/main/java/org/renegade/nativeapp/ReaderSession.java'] =
    Buffer.from(readerSessionJava)
  files['app/src/main/java/org/renegade/nativeapp/ReaderPkce.java'] = Buffer.from(readerPkceJava)
  files['app/src/main/java/org/renegade/nativeapp/ReaderRange.java'] = Buffer.from(readerRangeJava)
  files['app/src/main/java/org/renegade/nativeapp/ReaderProtectedDataSource.java'] = Buffer.from(
    readerProtectedDataSourceJava,
  )
  files['app/src/main/java/org/renegade/nativeapp/ReaderAudioService.java'] =
    Buffer.from(audioService)
  const entries = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }))
  const digest = sha(canonicalAppJSON(entries))
  files['renegade-inputs.json'] = Buffer.from(
    canonicalAppJSON({
      template: 'android-native-reader-v2',
      specDigest: base.specDigest,
      digest,
      files: entries,
    }) + '\n',
  )
  return { files, digest, specDigest: base.specDigest }
}

const readerActivity = `package org.renegade.nativeapp;

import android.app.Activity;
import android.os.Bundle;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.*;
import android.view.View;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

public final class MainActivity extends Activity {
    private final ExecutorService io=Executors.newFixedThreadPool(2);
    private final AtomicInteger generation=new AtomicInteger();
    private final ExecutorService privateIo=Executors.newSingleThreadExecutor();
    private ReaderSession session;
    private final ExecutorService inboxIo=Executors.newSingleThreadExecutor();
    private ReaderSession.InboxWatch inboxWatch;
    private boolean resumeInbox=false;
    private boolean inboxRefreshPending=false;
    private String inboxSnapshot="";
    private boolean inboxVisible=false;
    private boolean storeVisible=false;
    private android.media.MediaPlayer protectedPlayer; // protected audio thread only
    private volatile ReaderProtectedDataSource protectedSource;
    private android.os.HandlerThread protectedAudioThread;
    private android.os.Handler protectedAudio;

    private LinearLayout body;
    private JSONObject spec;
    private String origin,siteId,appId,endpoint;
    private int revision;
    private SharedPreferences saved;

    private static final int MAX=64*1024;

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        try{
            spec=new JSONObject(read(getAssets().open("app-spec.json"),MAX));
            origin=spec.getString("origin"); siteId=spec.getString("siteId"); appId=spec.getString("appId"); revision=spec.getInt("revision");
            URI parsed=new URI(origin);
            if(!"https".equals(parsed.getScheme())||parsed.getHost()==null||parsed.getUserInfo()!=null||parsed.getPort()!=-1||!"".equals(parsed.getRawPath())||parsed.getQuery()!=null||parsed.getFragment()!=null||!"reader".equals(spec.getString("audience")))throw new IOException("Invalid reader scope");
            endpoint=origin+"/api/native/v1/reader/"+appId+"/";
            saved=getSharedPreferences("reader-public-"+cacheScope(origin+"|"+siteId+"|"+appId+"|"+revision),MODE_PRIVATE);
            session=new ReaderSession(origin,appId,spec.getString("androidId"));
            showHome();
            handleLink(getIntent());
        }catch(Exception ignored){screen("Reader unavailable");label("The frozen app settings could not be loaded.",16);}
    }
    @Override protected void onNewIntent(Intent intent){super.onNewIntent(intent);setIntent(intent);handleLink(intent);}
    private void handleLink(Intent intent){
        if(intent==null||intent.getDataString()==null||origin==null)return;
        String link=intent.getDataString();
        if(session!=null&&session.isCallback(link)){
            setIntent(new Intent());
            final int op=generation.incrementAndGet();screen("Connecting account");nav();
            privateIo.submit(()->{try{if(!session.complete(link))throw new IOException("Sign-in expired");screenOn(op,this::account);}catch(Exception ignored){screenOn(op,()->{screen("Sign-in expired or unavailable");nav();button("Connect account",this::connectAccount);});}});
            return;
        }
        if(!link.startsWith(origin+"/"))return;
        String path=link.substring(origin.length());
        if(!safePath(path))return;
        String cachedId=null;
        if(saved!=null)for(String key:saved.getAll().keySet()){JSONObject entry=getSaved(key);JSONObject item=entry==null?null:entry.optJSONObject("article");if(item!=null&&path.equals(item.optString("path"))){cachedId=key;break;}}
        if(cachedId!=null)article("id="+enc(cachedId),cachedId);else article("path="+enc(path),null);
    }
    private boolean safePath(String path){
        if(path==null||path.length()>512||!path.matches("/[A-Za-z0-9._~/-]+")||path.startsWith("//")||path.endsWith("/")||path.contains("//"))return false;
        String[] parts=path.substring(1).split("/");
        for(String part:parts)if(part.equals(".")||part.equals(".."))return false;
        for(String denied:new String[]{"admin","api","builder","login","setup","member-auth","members","media","auth","enroll"})if(parts[0].equalsIgnoreCase(denied))return false;
        return true;
    }
    private String cacheScope(String value)throws Exception{
        byte[] bytes=java.security.MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex=new StringBuilder();for(byte b:bytes)hex.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return hex.toString();
    }
    private String enc(String value){try{return URLEncoder.encode(value,"UTF-8");}catch(Exception e){throw new IllegalArgumentException();}}
    private int dp(int n){return (int)(n*getResources().getDisplayMetrics().density);}
    private void screen(String heading){screen(heading,false);}
    private void screen(String heading,boolean keepInbox){
        if(!keepInbox)stopInbox();
        storeVisible=false;
        stopProtected();
        ScrollView scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        body=new LinearLayout(this);body.setOrientation(LinearLayout.VERTICAL);body.setPadding(dp(16),dp(16),dp(16),dp(16));
        body.setBackgroundColor(getColor(R.color.brand_background));
        scroll.addView(body);setContentView(scroll);
        scroll.setOnApplyWindowInsetsListener((v,i)->{v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());return i;});
        label(heading,26);
    }
    private void label(String value,int sp){
        TextView view=new TextView(this);view.setTextColor(getColor(R.color.brand_foreground));view.setTextSize(sp);view.setText(value);view.setPadding(0,dp(5),0,dp(5));body.addView(view);
    }
    private void button(String text,Runnable action){Button b=new Button(this);b.setText(text);b.setAllCaps(false);b.setMinHeight(dp(48));b.setOnClickListener(v->action.run());body.addView(b);}
    private void nav(){button("Home",this::showHome);button("Saved articles",this::savedList);if(hasFeature("community")||hasFeature("membership")||hasFeature("notifications")||hasFeature("store"))button("Account",this::account);}
    private void openWeb(String path){
        if(!path.equals("/members/settings")&&!path.equals("/members/settings/delete")&&!path.equals("/notifications"))return;
        try{startActivity(new Intent(Intent.ACTION_VIEW,android.net.Uri.parse(origin+path)));}catch(Exception ignored){label("Could not open the site in your browser.",16);}
    }
    private void protectedArticle(String path){
        if(!safePath(path)||session==null||!session.hasSession())return;
        final int op=generation.incrementAndGet();getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);screen("Checking member access");nav();
        privateIo.submit(()->{try{
            JSONObject item=session.read("protected-article","path="+enc(path));
            if(!siteId.equals(item.optString("siteId"))||!appId.equals(item.optString("appId"))||revision!=item.optInt("specRevision")||!origin.equals(item.optString("origin"))||!path.equals(item.optString("path"))||!"protected-article".equals(item.optString("kind"))||!"entitlement-restricted".equals(item.optString("visibility"))||!item.has("offlineAllowed")||item.getBoolean("offlineAllowed"))throw new IOException("Invalid private response");
            JSONArray blocks=item.getJSONArray("blocks");
            screenOn(op,()->{screen(item.optString("title","Members-only article"));nav();label("Members-only · not available offline",14);for(int i=0;i<Math.min(blocks.length(),100);i++){JSONObject block=blocks.optJSONObject(i);if(block!=null&&block.optString("text").length()<=4000)label(block.optString("text"),17);}if(item.optBoolean("truncated"))label("Read the rest on your website.",14);});
        }catch(Exception ignored){screenOn(op,()->{screen("Members-only article unavailable");nav();label("Current access could not be verified. No private copy is stored.",16);button("Retry",()->protectedArticle(path));});}});
    }
    private void connectAccount(){
        final int op=generation.incrementAndGet();screen("Connect account");nav();label("Sign in on your own website. This app will not ask for your password.",16);
        privateIo.submit(()->{try{String url=session.begin();screenOn(op,()->{try{startActivity(new Intent(Intent.ACTION_VIEW,android.net.Uri.parse(url)));label("Return here after approving the connection.",16);}catch(Exception ignored){label("Could not open your browser.",16);}});}catch(Exception ignored){screenOn(op,()->{label("Could not connect. Try again.",16);button("Retry",this::connectAccount);});}});
    }
    private void account(){
        if(session==null)return;
        final int op=generation.incrementAndGet();screen("Account");nav();
        if(!session.hasSession()){label("Connect your existing account to access member features. Sign-in is held in memory on this device.",16);button("Connect account",this::connectAccount);button("Manage account in browser",()->openWeb("/members/settings"));return;}
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        label("Checking your account…",16);
        privateIo.submit(()->{try{
            session.read("session","");
            JSONObject profile=hasFeature("community")?session.read("profile",""):null;
            JSONObject membership=hasFeature("membership")?session.read("membership",""):null;
            screenOn(op,()->{screen("Account");nav();
                if(profile!=null){label(profile.optString("displayName","Member"),22);label(profile.optString("bio",""),16);button("Edit profile",()->editProfile(profile));}
                if(membership!=null){String state=membership.optString("state");label("Membership: "+("effective-access".equals(state)?"Access active":"no-effective-access".equals(state)?"No current access":"Access status unavailable"),16);
                    if(hasFeature("articles")){EditText path=new EditText(this);path.setSingleLine(true);path.setHint("Members-only article URL or path");body.addView(path);button("Open members-only article",()->{String value=path.getText().toString().trim();if(value.startsWith(origin+"/"))value=value.substring(origin.length());if(safePath(value))protectedArticle(value);else label("Enter an article path on this site.",16);});}}

                if(hasFeature("podcasts")&&hasFeature("membership"))button("Members-only podcasts",()->protectedPodcasts(1));
                if(hasFeature("community"))button("Community",this::community);
                if(hasFeature("notifications"))button("Notifications",()->inbox(null));
                if(hasFeature("store"))button("Review physical cart",this::storeCart);
                button("Manage profile and billing in browser",()->openWeb("/members/settings"));
                button("Request account deletion in browser",()->{signOut();openWeb("/members/settings/delete");});
                button("Sign out of app",()->signOut());
            });
        }catch(Exception ignored){screenOn(op,()->{screen("Account unavailable");nav();label("Private data is not saved offline. Reconnect or sign in again.",16);button("Retry",this::account);button("Manage account in browser",()->openWeb("/members/settings"));button("Sign out of app",()->signOut());});}});
    }
    private boolean storeScope(JSONObject dto){JSONObject protocol=dto.optJSONObject("protocol");return protocol!=null&&protocol.optInt("major")==1&&siteId.equals(dto.optString("siteId"))&&appId.equals(dto.optString("appId"))&&origin.equals(dto.optString("origin"))&&revision==dto.optInt("specRevision")&&"reader".equals(dto.optString("audience"))&&dto.has("offlineAllowed")&&!dto.optBoolean("offlineAllowed",true);}
    private String cartMoney(JSONObject line)throws Exception{
        String amount=line.getString("unitPriceMinor"),currency=line.getString("currency");if(!amount.matches("[0-9]{1,12}")||!currency.matches("[A-Z]{3}"))throw new IOException("Invalid price");
        int fraction=java.util.Currency.getInstance(currency).getDefaultFractionDigits();if(fraction<0||fraction>4)throw new IOException("Invalid currency");return currency+" "+new java.math.BigDecimal(amount).movePointLeft(fraction).toPlainString();
    }
    private void storeScreen(String title){screen(title);storeVisible=true;getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);nav();}
    private void storeCart(){
        if(!hasFeature("store")||session==null)return;if(!session.hasSession()){account();return;}
        final int op=generation.incrementAndGet();storeScreen("Checking physical cart");
        privateIo.submit(()->{try{JSONObject review=session.read("store-review","");if(!storeScope(review))throw new IOException("Wrong store scope");String state=review.optString("state");
            if(!state.equals("physical-review")){screenOn(op,()->{storeScreen("Cart unavailable");label(state.equals("empty")?"No current cart. Review physical items again after adding them on your regular website.":"Mixed, unsupported or changed carts cannot be checked out from this app. Existing membership access is unaffected.",16);button("Reload",this::storeCart);button("Account",this::account);});return;}
            String cart=review.getString("cartId"),digest=review.getString("reviewDigest");int version=review.getInt("cartVersion");JSONArray lines=review.getJSONArray("lines");if(!uuid(cart)||version<1||!digest.matches("[0-9a-f]{64}")||lines.length()<1||lines.length()>100)throw new IOException("Invalid cart review");
            java.util.ArrayList<String> descriptions=new java.util.ArrayList<>();for(int i=0;i<lines.length();i++){JSONObject line=lines.getJSONObject(i);int qty=line.getInt("quantity");if(!uuid(line.getString("productId"))||qty<1||qty>9999)throw new IOException("Invalid cart line");descriptions.add(line.getString("title")+" × "+qty+" · "+cartMoney(line)+" per item");}
            JSONObject cmd=new JSONObject().put("action","prepare").put("specRevision",revision).put("cartId",cart).put("cartVersion",version).put("reviewDigest",digest).put("idempotencyKey",java.util.UUID.randomUUID().toString());
            screenOn(op,()->{storeScreen("Review physical cart");for(String description:descriptions)label(description,17);label("Line prices only. Discounts, tax, shipping and payment are confirmed in your browser. No order has been placed.",16);button("Prepare browser review",()->prepareStore(cmd));button("Reload cart",this::storeCart);});
        }catch(Exception ignored){screenOn(op,()->{storeScreen("Cart review unavailable");label("Reconnect or reload your current cart.",16);button("Retry",this::storeCart);});}});
    }
    private void prepareStore(JSONObject cmd){
        final int op=generation.incrementAndGet();storeScreen("Preparing browser review");
        privateIo.submit(()->{try{JSONObject receipt=session.write("store-handoff",cmd);if(!storeScope(receipt)||!"review-in-browser".equals(receipt.getString("state"))||!cmd.getString("cartId").equals(receipt.getString("cartId"))||cmd.getInt("cartVersion")!=receipt.getInt("cartVersion"))throw new IOException("Wrong handoff scope");
            URI u=new URI(receipt.getString("browserUrl")),base=new URI(origin);String expected="/api/native/v1/reader/"+appId+"/store-confirm",q=u.getRawQuery();
            if(!"https".equals(u.getScheme())||!base.getHost().equals(u.getHost())||u.getPort()!=-1||u.getUserInfo()!=null||u.getFragment()!=null||!expected.equals(u.getRawPath())||q==null||!q.startsWith("handoff=")||!uuid(q.substring(8))||!u.toString().equals(origin+expected+"?"+q))throw new IOException("Invalid review destination");
            screenOn(op,()->{storeScreen("Continue in your browser");label("Sign in with the same member account to review the physical cart. No order has been placed.",16);button("Open browser review",()->{try{startActivity(new Intent(Intent.ACTION_VIEW,android.net.Uri.parse(u.toString())));}catch(Exception ignored){label("Could not open the browser.",16);}});button("Reload cart",this::storeCart);});
        }catch(Exception ignored){screenOn(op,()->{storeScreen("Browser review not confirmed");button("Retry exact review",()->prepareStore(cmd));button("Reload cart",this::storeCart);});}});
    }
    private void stopInbox(){
        inboxVisible=false;inboxRefreshPending=false;
        ReaderSession.InboxWatch watch=inboxWatch;inboxWatch=null;if(watch!=null)watch.stop();
    }
    private void inbox(String cursor){
        int op=generation.incrementAndGet();screen("Notifications");nav();getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        inboxVisible=true;inboxSnapshot="";
        label("Loading notices…",16);
        refreshInbox(op,cursor);
    }
    private void refreshInbox(int op,String cursor){
        if(!inboxVisible||inboxRefreshPending||generation.get()!=op)return;
        inboxRefreshPending=true;
        privateIo.submit(()->{try{JSONObject data=session.read("inbox",cursor==null?"":"cursor="+enc(cursor));
            if(!siteId.equals(data.optString("siteId"))||!appId.equals(data.optString("appId"))||revision!=data.optInt("specRevision")||!origin.equals(data.optString("origin"))||!data.has("offlineAllowed")||data.getBoolean("offlineAllowed"))throw new IOException("Invalid inbox scope");
            JSONArray rows=data.getJSONArray("notifications");screenOn(op,()->{
                if(!inboxVisible)return;inboxRefreshPending=false;
                String next=data.isNull("nextCursor")?"":data.optString("nextCursor","");
                String snapshot=rows.toString()+"|"+data.optInt("pageUnreadCount")+"|"+(!next.isEmpty());
                if(!snapshot.equals(inboxSnapshot)){
                    inboxSnapshot=snapshot;
                    screen("Notifications",true);nav();label("Unread on this page: "+data.optInt("pageUnreadCount"),16);
                    if(rows.length()==0)label("No visible notices in this page.",16);
                    for(int i=0;i<Math.min(20,rows.length());i++){JSONObject item=rows.optJSONObject(i);if(item!=null&&uuid(item.optString("id")))button((item.optBoolean("read")?"Read: ":"Unread: ")+("reply".equals(item.optString("kind"))?"Reply":"Activity")+" · "+item.optString("createdAt"),()->openNotice(item.optString("id")));}
                    if(next.matches("[A-Za-z0-9_-]{1,256}"))button("Next page",()->inbox(next));
                    button("Notification preferences",this::pushPreferences);button("Refresh notices",()->inbox(null));button("Open full inbox on your website",()->openWeb("/notifications"));
                }
                if(inboxWatch==null&&cursor==null)startInboxWatch(op);
            });
        }catch(Exception e){screenOn(op,()->{if(!inboxVisible)return;screen("Notifications unavailable");nav();button("Retry",()->inbox(cursor));});}});
    }
    private void startInboxWatch(int op){
        if(!inboxVisible||inboxWatch!=null)return;
        ReaderSession.InboxWatch watch=session.new InboxWatch();inboxWatch=watch;
        inboxIo.submit(()->{
            try{watch.watch(()->screenOn(op,()->{if(inboxWatch==watch)refreshInbox(op,null);}));}
            catch(Exception e){screenOn(op,()->{
                if(inboxWatch!=watch)return;
                stopInbox();screen("Notifications disconnected");nav();label("Reconnect to check your current inbox.",16);button("Retry",()->inbox(null));
            });}
            finally{screenOn(op,()->{if(inboxWatch==watch){inboxWatch=null;}});}
        });
    }
    private void openNotice(String id){
        if(!uuid(id))return;int op=generation.incrementAndGet();screen("Checking notice");nav();
        privateIo.submit(()->{try{JSONObject data=session.read("inbox-notice","id="+enc(id));
            if(!id.equals(data.optString("id"))||!siteId.equals(data.optString("siteId"))||!appId.equals(data.optString("appId"))||revision!=data.optInt("specRevision")||!origin.equals(data.optString("origin"))||!"/notifications".equals(data.optString("detailsPath"))||!data.has("offlineAllowed")||data.getBoolean("offlineAllowed"))throw new IOException("Invalid notice scope");
            screenOn(op,()->{screen("reply".equals(data.optString("kind"))?"Reply notice":"Activity notice");nav();label(data.optBoolean("read")?"Read":"Unread",16);if(!data.optBoolean("read"))button("Mark read",()->{try{JSONObject input=new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("notificationId",id);submitPrivate("inbox-mark-read",input,()->openNotice(id));}catch(JSONException ignored){label("Unable to prepare request.",16);}});button("View current details on website",()->openWeb("/notifications"));button("Return to inbox",()->inbox(null));});
        }catch(Exception e){screenOn(op,()->{screen("Notice no longer available");nav();button("Return to inbox",()->inbox(null));});}});
    }
    private void pushPreferences(){
        int op=generation.incrementAndGet();screen("Notification preferences");nav();label("Loading preferences…",16);
        privateIo.submit(()->{try{JSONObject data=session.read("push-preferences","");
            if(!siteId.equals(data.optString("siteId"))||!appId.equals(data.optString("appId"))||revision!=data.optInt("specRevision")||!origin.equals(data.optString("origin")))throw new IOException("Invalid preference scope");
            JSONObject topics=data.getJSONObject("topics");
            screenOn(op,()->{screen("Notification preferences");nav();button("Back to notifications",()->inbox(null));
                label("Choose optional alerts for replies and important account activity. Your in-app inbox works without push.",16);
                label("Push delivery is not configured yet. Saving preferences does not request device permission.",16);
                CheckBox replies=new CheckBox(this);replies.setText("Replies");replies.setChecked(topics.optBoolean("replies"));body.addView(replies);
                CheckBox account=new CheckBox(this);account.setText("Account activity");account.setChecked(topics.optBoolean("account"));body.addView(account);
                label("Marketing alerts are disabled.",14);
                button("Save choices",()->{try{JSONObject input=new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("expectedRevision",data.getInt("revision")).put("action","consent").put("replies",replies.isChecked()).put("account",account.isChecked());submitPrivate("push-preferences",input,this::pushPreferences);}catch(JSONException ignored){label("Could not prepare preferences.",16);}});
                button("Turn off push alerts",()->{try{JSONObject input=new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("expectedRevision",data.getInt("revision")).put("action","unregister");submitPrivate("push-preferences",input,this::pushPreferences);}catch(JSONException ignored){label("Could not prepare change.",16);}});
            });
        }catch(Exception e){screenOn(op,()->{screen("Preferences unavailable");nav();button("Retry",this::pushPreferences);});}});
    }
    private void editProfile(JSONObject profile){
        generation.incrementAndGet();screen("Edit profile");nav();button("Cancel",this::account);
        EditText name=new EditText(this);name.setHint("Display name");name.setText(profile.optString("displayName"));body.addView(name);
        EditText bio=new EditText(this);bio.setHint("Bio");bio.setText(profile.optString("bio"));body.addView(bio);
        button("Save profile",()->{String n=name.getText().toString().trim(),b=bio.getText().toString();
            if(n.isEmpty()||n.length()>120||b.length()>2000){label("Check the display name and bio lengths.",16);return;}
            try{JSONObject input=new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("expectedRevision",profile.getString("revision")).put("changes",new JSONObject().put("displayName",n).put("bio",b));submitPrivate("profile",input,this::account);}catch(JSONException e){label("Profile unavailable.",16);}
        });
    }
    private void signOut(){
        final int op=generation.incrementAndGet();screen("Signing out");nav();
        privateIo.submit(()->{boolean revoked=session.logout();screenOn(op,()->{getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);screen("Signed out");nav();label(revoked?"App session revoked.":"Private app data cleared. Server revocation could not be confirmed; manage sessions on your website.",16);button("Connect account",this::connectAccount);});});
    }
    private void community(){communityPage(1);}
    private void communityPage(int page){
        final int op=generation.incrementAndGet();screen("Community");nav();label("Loading member discussions…",16);
        privateIo.submit(()->{try{
            JSONObject terms=session.read("community-terms","");JSONObject threads=session.read("community-threads","page="+page);
            screenOn(op,()->{screen("Community");nav();
                JSONObject policy=terms.optJSONObject("policy");String state=terms.optString("state");
                label("Posting: "+terms.optString("moderation","unavailable"),14);
                if(policy==null)label("Community terms are not configured. Posting unavailable.",16);
                else if(!"accepted".equals(state)){
                    label("Review community terms version "+policy.optInt("version"),18);label(policy.optString("text"),16);
                    button("Accept these terms",()->acceptTerms(policy));
                }else label("Current community terms accepted.",16);
                if("accepted".equals(state)&&"clear".equals(terms.optString("moderation")))button("New forum thread",()->forums(policy));
                button("Rooms",this::rooms);button("Blocked or muted members",this::safetyList);
                JSONArray rows=threads.optJSONArray("threads");if(rows==null||rows.length()==0)label("No visible threads.",16);
                else for(int i=0;i<Math.min(rows.length(),20);i++){JSONObject row=rows.optJSONObject(i);if(row!=null&&uuid(row.optString("id")))button(row.optString("title","Thread"),()->thread(row.optString("id"),policy,"accepted".equals(state)&&"clear".equals(terms.optString("moderation"))));}
                if(page>1)button("Previous page",()->communityPage(page-1));
                if(threads.optBoolean("hasNextPage")&&page<100)button("Next page",()->communityPage(page+1));
            });
        }catch(Exception ignored){screenOn(op,()->{screen("Community unavailable");nav();button("Retry",()->communityPage(page));});}});
    }
    private JSONObject command(JSONObject policy)throws JSONException{return new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("policyId",policy.getString("id")).put("policyVersion",policy.getInt("version"));}
    private void acceptTerms(JSONObject policy){
        try{submitPrivate("community-terms",command(policy).put("accept",true),this::community);}catch(JSONException e){label("Terms unavailable.",16);}
    }
    private void forums(JSONObject policy){
        final int op=generation.incrementAndGet();screen("Choose forum");nav();
        privateIo.submit(()->{try{JSONArray rows=session.read("community-forums","").getJSONArray("forums");screenOn(op,()->{screen("Choose forum");nav();button("Community",this::community);for(int i=0;i<Math.min(rows.length(),100);i++){JSONObject row=rows.optJSONObject(i);if(row!=null&&uuid(row.optString("id")))button(row.optString("name","Forum"),()->compose(policy,row.optString("id"),true));}});}catch(Exception ignored){screenOn(op,()->label("Forums unavailable.",16));}});
    }
    private void thread(String id,JSONObject policy,boolean canWrite){threadPage(id,policy,canWrite,1);}
    private void threadPage(String id,JSONObject policy,boolean canWrite,int page){
        if(!uuid(id))return;final int op=generation.incrementAndGet();screen("Loading discussion");nav();
        privateIo.submit(()->{try{JSONObject response=session.read("community-thread","id="+enc(id)+"&page="+page);JSONObject title=response.getJSONObject("thread");JSONArray posts=response.getJSONArray("posts");screenOn(op,()->{screen(title.optString("title","Discussion"));nav();button("Community",this::community);
            for(int i=0;i<Math.min(posts.length(),20);i++){JSONObject post=posts.optJSONObject(i);if(post!=null){label(post.optString("author","Member"),14);label(post.optString("body",""),17);
                if(uuid(post.optString("id")))button("Report this post",()->reportPost(id,post.optString("id"),policy,canWrite,page));
                if(post.optBoolean("safetyAvailable")&&uuid(post.optString("id")))button("Member safety controls",()->postSafety(id,post.optString("id"),page,()->threadPage(id,policy,canWrite,page)));
            }}
            if(page>1)button("Previous page",()->threadPage(id,policy,canWrite,page-1));
            if(response.optBoolean("hasNextPage")&&page<100)button("Next page",()->threadPage(id,policy,canWrite,page+1));
            if(canWrite&&policy!=null&&"open".equals(title.optString("status")))button("Reply",()->compose(policy,id,false));});}
            catch(Exception ignored){screenOn(op,()->{screen("Discussion unavailable");nav();button("Community",this::community);});}});
    }
    private void reportPost(String threadId,String postId,JSONObject policy,boolean canWrite,int page){
        generation.incrementAndGet();screen("Report post");nav();button("Cancel",()->threadPage(threadId,policy,canWrite,page));
        EditText reason=new EditText(this);reason.setHint("Reason for report");reason.setSingleLine(true);body.addView(reason);
        EditText details=new EditText(this);details.setHint("Optional details");details.setMinLines(2);body.addView(details);
        button("Submit report",()->{String r=reason.getText().toString().trim(),d=details.getText().toString().trim();if(r.isEmpty()||r.length()>120||d.length()>1000){label("Check report length.",16);return;}
            try{JSONObject input=new JSONObject().put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("threadId",threadId).put("postId",postId).put("page",page).put("reason",r).put("details",d);
                submitPrivate("community-report",input,()->{screen("Report submitted");nav();button("Return to discussion",()->threadPage(threadId,policy,canWrite,page));});
            }catch(JSONException ignored){label("Unable to prepare report.",16);}
        });
    }
    private void postSafety(String threadId,String postId,int page,Runnable done){
        try{safety("threadId="+enc(threadId)+"&postId="+enc(postId)+"&page="+page,new JSONObject().put("post",new JSONObject().put("threadId",threadId).put("postId",postId).put("page",page)),done);}catch(JSONException ignored){label("Safety controls unavailable.",16);}
    }
    private void safetyList(){
        int op=generation.incrementAndGet();screen("Blocked or muted members");nav();button("Community",this::community);
        privateIo.submit(()->{try{JSONObject result=session.read("community-relationships","");JSONArray rows=result.getJSONArray("relationships");screenOn(op,()->{
            if(rows.length()==0)label("No active blocks or mutes.",16);
            for(int i=0;i<Math.min(100,rows.length());i++){JSONObject row=rows.optJSONObject(i);if(row!=null&&uuid(row.optString("relationId"))){String id=row.optString("relationId");
                button((row.optBoolean("blocked")?"Blocked":"Muted")+" member "+(i+1),()->{try{safety("relationId="+enc(id),new JSONObject().put("relationId",id),this::safetyList);}catch(JSONException ignored){label("Safety controls unavailable.",16);}});
            }}if(result.optBoolean("incomplete"))label("More controls may be available on the website.",14);
        });}catch(Exception ignored){screenOn(op,()->label("Safety controls unavailable.",16));}});
    }
    private void safety(String query,JSONObject selector,Runnable done){
        final int op=generation.incrementAndGet();screen("Member safety");nav();button("Return",done);
        privateIo.submit(()->{try{JSONObject relation=session.read("community-safety",query);
            if(relation.has("targetMemberId")||!relation.optString("revision").matches("[a-f0-9]{64}"))throw new IOException("Invalid safety response");
            screenOn(op,()->{screen("Member safety");nav();button("Return",done);
                for(String kind:new String[]{"block","mute"}){boolean active=relation.optBoolean(kind.equals("block")?"blocked":"muted");button((active?"Undo ":"")+kind,()->{try{JSONObject input=new JSONObject(selector.toString()).put("idempotencyKey",java.util.UUID.randomUUID().toString()).put("specRevision",revision).put("kind",kind).put("active",!active).put("expectedRevision",relation.getString("revision"));submitPrivate("community-relationship",input,done);}catch(JSONException ignored){label("Unable to prepare safety action.",16);}});}
            });
        }catch(Exception ignored){screenOn(op,()->{label("Member safety state unavailable.",16);button("Return to discussion",done);});}});
    }
    private void rooms(){
        final int op=generation.incrementAndGet();screen("Rooms");nav();button("Community",this::community);
        privateIo.submit(()->{try{JSONArray rows=session.read("community-rooms","").getJSONArray("rooms");screenOn(op,()->{screen("Rooms");nav();button("Community",this::community);if(rows.length()==0)label("No rooms you can access.",16);for(int i=0;i<Math.min(rows.length(),100);i++){JSONObject row=rows.optJSONObject(i);if(row!=null&&uuid(row.optString("id")))button(row.optString("title","Room"),()->room(row.optString("id"),0));}});}catch(Exception ignored){screenOn(op,()->label("Rooms unavailable.",16));}});
    }
    private void room(String id,long after){
        final int op=generation.incrementAndGet();screen("Loading room");nav();button("Rooms",this::rooms);
        privateIo.submit(()->{try{JSONObject response=session.read("community-room","id="+enc(id)+"&after="+after);JSONObject room=response.getJSONObject("room");JSONArray rows=response.getJSONArray("messages");screenOn(op,()->{screen(room.optString("title","Room"));nav();button("Rooms",this::rooms);if(rows.length()==0)label("No visible messages in this page.",16);long next=after;for(int i=0;i<Math.min(rows.length(),20);i++){JSONObject row=rows.optJSONObject(i);if(row!=null){label(row.optString("body"),17);next=Math.max(next,row.optLong("sequence"));}}final long cursor=next;if(cursor>after)button("Read newer messages",()->room(id,cursor));button("Refresh room",()->room(id,0));});}catch(Exception ignored){screenOn(op,()->{screen("Room unavailable");nav();button("Rooms",this::rooms);});}});
    }
    private void compose(JSONObject policy,String target,boolean isThread){
        generation.incrementAndGet();screen(isThread?"New forum thread":"Reply");nav();button("Cancel",this::community);
        EditText title=new EditText(this);title.setHint("Title");title.setSingleLine(true);if(isThread)body.addView(title);
        EditText message=new EditText(this);message.setHint("Write your post");message.setMinLines(3);body.addView(message);
        button("Review and submit",()->{String text=message.getText().toString().trim(),heading=title.getText().toString().trim();
            if(text.isEmpty()||text.length()>2000||(isThread&&(heading.isEmpty()||heading.length()>180))){label("Check the title and body length.",16);return;}
            try{JSONObject input=command(policy).put("body",text);
                if(isThread)input.put("forumId",target).put("title",heading);else input.put("threadId",target);
                new android.app.AlertDialog.Builder(this).setTitle("Publish to this site?").setMessage((isThread?heading+"\\n\\n":"")+text).setNegativeButton("Keep editing",null).setPositiveButton("Publish",(d,w)->submitPrivate(isThread?"community-thread-create":"community-reply",input,this::community)).show();
            }catch(JSONException ignored){label("Could not prepare post.",16);}
        });
    }
    private void submitPrivate(String action,JSONObject input,Runnable done){
        final int op=generation.incrementAndGet();screen("Submitting");nav();
        privateIo.submit(()->{try{session.write(action,input);screenOn(op,done);}catch(Exception ignored){screenOn(op,()->{screen("Request not confirmed");nav();label("Retry the exact request, or reload community state before starting another.",16);button("Retry same request",()->submitPrivate(action,input,done));button("Return to account",this::account);});}});
    }
    private void showHome(){
        if(spec==null)return;
        int op=generation.incrementAndGet();
        screen(spec.optString("name","Reader"));
        label("Loading published articles…",16);
        button("Saved articles",this::savedList);
        if(hasFeature("community")||hasFeature("membership")||hasFeature("notifications")||hasFeature("store"))button("Account",this::account);
        io.submit(()->{
            try{
                JSONObject feed=new JSONObject(fetch("articles","",null).body);
                JSONArray articles=feed.getJSONArray("articles");
                screenOn(op,()->{
                    screen(spec.optString("name","Reader"));nav();
                    EditText query=new EditText(this);query.setSingleLine(true);query.setHint("Search published articles");body.addView(query);
                    button("Search",()->search(query.getText().toString()));
                    if(spec.optJSONArray("features")!=null&&hasFeature("podcasts"))button("Podcasts",this::podcasts);
                    if(articles.length()==0)label("No public articles yet.",16);
                    for(int i=0;i<Math.min(articles.length(),25);i++){JSONObject item=articles.optJSONObject(i);if(item!=null&&matches(item,false))articleRow(item);}
                });
            }catch(Exception ignored){screenOn(op,()->{screen("Connection unavailable");label("Saved articles can still be read offline.",16);button("Retry",this::showHome);button("Saved articles",this::savedList);});}
        });
    }
    private boolean hasFeature(String feature){JSONArray a=spec.optJSONArray("features");if(a==null)return false;for(int i=0;i<a.length();i++)if(feature.equals(a.optString(i)))return true;return false;}
    private boolean matches(JSONObject item,boolean detail){
        return siteId.equals(item.optString("siteId"))&&appId.equals(item.optString("appId"))&&revision==item.optInt("revision")&&(!detail||origin.equals(item.optString("origin"))&&"public".equals(item.optString("visibility"))&&"published-article".equals(item.optString("kind"))&&safePath(item.optString("path")));
    }
    private boolean uuid(String s){return s!=null&&s.matches("[0-9a-fA-F-]{36}");}
    private void articleRow(JSONObject item){String id=item.optString("resourceId");if(!uuid(id))return;button(item.optString("title","Article"),()->article("id="+enc(id),id));label(item.optString("summary",""),14);}
    private void search(String query){
        if(query.trim().isEmpty()||query.length()>120)return;
        int op=generation.incrementAndGet();screen("Searching");nav();
        io.submit(()->{try{
            JSONObject result=new JSONObject(fetch("search","q="+enc(query),null).body);JSONArray rows=result.getJSONArray("items");
            screenOn(op,()->{screen("Search results");nav();if(rows.length()==0)label("No matching published articles.",16);for(int i=0;i<Math.min(10,rows.length());i++){JSONObject row=rows.optJSONObject(i);if(row!=null)articleRow(row);}});
        }catch(Exception e){screenOn(op,()->{screen("Search unavailable");nav();});}});
    }
    private void article(String query,String cachedId){
        int op=generation.incrementAndGet();screen("Loading article");nav();
        JSONObject cached=cachedId==null?null:getSaved(cachedId);
        String etag=cached==null?null:cached.optString("etag",null);
        io.submit(()->{
            try{
                Reply reply=fetch("article",query,etag);
                switch(reply.status){
                    case 404:
                        if(cachedId==null&&query.startsWith("path=")&&hasFeature("membership")&&session!=null&&session.hasSession()){
                            String requestedPath=URLDecoder.decode(query.substring(5),"UTF-8");
                            if(safePath(requestedPath)){screenOn(op,()->protectedArticle(requestedPath));return;}
                        }
                        if(cachedId!=null)saved.edit().remove(cachedId).apply();
                        screenOn(op,()->{screen("Article unavailable");label("It may have been withdrawn. Any saved copy was removed.",16);nav();});return;
                    case 304:
                        if(cached==null||etag==null||!etag.equals(reply.etag))throw new IOException("Unexpected not modified");
                        JSONObject existing=cached.getJSONObject("article");
                        if(!matches(existing,true))throw new IOException("Invalid cached scope");
                        screenOn(op,()->render(existing,etag,false));return;
                    case 200:
                        JSONObject item=new JSONObject(reply.body);
                        if(!matches(item,true)||!uuid(item.optString("resourceId")))throw new IOException("Invalid reader response");
                        if(cached!=null){if(!cachedId.equals(item.optString("resourceId")))throw new IOException("Changed identity");savePublic(item,reply.etag);}
                        screenOn(op,()->render(item,reply.etag,false));return;
                    default:throw new IOException("Unavailable");
                }
            }catch(Exception ignored){
                if(cached!=null){JSONObject existing=cached.optJSONObject("article");if(existing!=null&&matches(existing,true)){screenOn(op,()->render(existing,etag,true));return;}}
                screenOn(op,()->{screen("Article could not be loaded");nav();});
            }
        });
    }
    private void render(JSONObject item,String etag,boolean stale){
        screen(item.optString("title","Article"));nav();
        if(stale)label("Offline saved copy — publication may have changed.",14);
        JSONArray blocks=item.optJSONArray("blocks");
        if(blocks!=null)for(int i=0;i<Math.min(100,blocks.length());i++){
            JSONObject block=blocks.optJSONObject(i);if(block==null)continue;
            String kind=block.optString("kind"),text=block.optString("text");
            if(text.length()>4000)continue;
            if(kind.equals("heading")||kind.equals("paragraph")||kind.equals("quote")||kind.equals("list-item")||kind.equals("fallback"))label((kind.equals("list-item")?"• ":"")+text,kind.equals("heading")?21:17);
        }
        if(item.optBoolean("truncated"))label("Some content is available only on the website.",14);
        if(!stale&&etag!=null)button("Save public article offline",()->{if(savePublic(item,etag))label("Saved to this device.",14);else label("Could not save this item.",14);});
        button("Remove saved copy",()->{saved.edit().remove(item.optString("resourceId")).apply();savedList();});
    }
    private synchronized boolean savePublic(JSONObject article,String etag){
        try{
            if(!matches(article,true)||etag==null||etag.length()>128||!uuid(article.optString("resourceId")))return false;
            JSONObject clean=safeCacheArticle(article);if(clean==null)return false;
            JSONObject wrapper=new JSONObject().put("article",clean).put("etag",etag).put("savedAt",System.currentTimeMillis());
            String encoded=wrapper.toString();if(encoded.getBytes(StandardCharsets.UTF_8).length>MAX)return false;
            String id=article.getString("resourceId");
            if(!saved.contains(id)&&saved.getAll().size()>=20){
                String oldest=null;long time=Long.MAX_VALUE;
                for(String key:saved.getAll().keySet()){JSONObject item=getSaved(key);if(item==null){saved.edit().remove(key).apply();continue;}long t=item.optLong("savedAt");if(t<time){time=t;oldest=key;}}
                if(oldest!=null)saved.edit().remove(oldest).apply();
            }
            return saved.edit().putString(id,encoded).commit();
        }catch(Exception e){return false;}
    }
    private JSONObject safeCacheArticle(JSONObject article)throws JSONException{
        if(!matches(article,true)||!uuid(article.optString("resourceId")))return null;
        JSONObject out=new JSONObject();
        for(String key:new String[]{"siteId","appId","origin","kind","visibility","resourceId","path","title","summary","publishedRevision"})out.put(key,article.getString(key));
        out.put("revision",article.getInt("revision")).put("truncated",article.optBoolean("truncated"));
        JSONArray blocks=article.getJSONArray("blocks"),safe=new JSONArray();int length=0;
        if(blocks.length()>100)return null;
        for(int i=0;i<blocks.length();i++){JSONObject block=blocks.getJSONObject(i);String kind=block.getString("kind"),text=block.getString("text");if(!(kind.equals("heading")||kind.equals("paragraph")||kind.equals("quote")||kind.equals("list-item")||kind.equals("fallback"))||text.length()>4000)return null;length+=text.length();if(length>20000)return null;safe.put(new JSONObject().put("kind",kind).put("text",text));}
        return out.put("blocks",safe);
    }
    private JSONObject getSaved(String id){try{String text=saved.getString(id,null);if(text==null)return null;JSONObject v=new JSONObject(text);JSONObject clean=safeCacheArticle(v.getJSONObject("article"));return clean==null?null:new JSONObject().put("article",clean).put("etag",v.getString("etag")).put("savedAt",v.optLong("savedAt"));}catch(Exception e){return null;}}
    private void savedList(){
        generation.incrementAndGet();screen("Saved public articles");button("Home",this::showHome);
        if(saved.getAll().isEmpty())label("No saved articles. Choose Save on a public article.",16);
        for(String id:saved.getAll().keySet()){
            JSONObject item=getSaved(id);
            if(item==null)continue;
            JSONObject a=item.optJSONObject("article");if(a!=null)button(a.optString("title","Article"),()->article("id="+enc(id),id));
        }
    }
    private void protectedPodcasts(int page){
        final int op=generation.incrementAndGet();getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        screen("Members-only podcasts");nav();label("Checking access…",16);
        privateIo.submit(()->{try{
            JSONObject result=session.read("protected-podcasts","page="+page);
            if(!origin.equals(result.optString("origin"))||!siteId.equals(result.optString("siteId"))||!appId.equals(result.optString("appId"))||revision!=result.optInt("specRevision")||!result.has("offlineAllowed")||result.getBoolean("offlineAllowed"))throw new IOException("Invalid private response");
            JSONArray rows=result.getJSONArray("episodes");
            screenOn(op,()->{screen("Members-only podcasts");nav();if(rows.length()==0)label("No playable member episodes on this page.",16);
                for(int i=0;i<Math.min(20,rows.length());i++){JSONObject row=rows.optJSONObject(i);if(row!=null&&uuid(row.optString("id"))&&ReaderRange.valid(row.optString("revision"),row.optString("mime"),row.optLong("size")))button("Play "+row.optString("title","Episode")+" · "+row.optString("showTitle"),()->playProtected(row));}
                int next=result.optInt("nextPage",0);if(next==page+1)button("Next page",()->protectedPodcasts(next));
                if(result.optBoolean("incomplete"))label("Discovery is limited; some shows may require the website.",14);
            });
        }catch(Exception ignored){screenOn(op,()->{screen("Members-only podcasts unavailable");nav();button("Retry",()->protectedPodcasts(page));});}});
    }
    private void playProtected(JSONObject row){
        int op=generation.incrementAndGet();screen(row.optString("title","Members-only audio"));nav();getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        label("Streaming only. Audio stops when leaving this screen or app.",16);
        button("Back to member podcasts",()->protectedPodcasts(1));
        try{
            audioAction("STOP");
            ReaderProtectedDataSource source=new ReaderProtectedDataSource(session,row.getString("id"),row.getString("mime"),row.getString("revision"),row.getLong("size"));
            if(protectedAudioThread==null){protectedAudioThread=new android.os.HandlerThread("ProtectedAudio");protectedAudioThread.start();protectedAudio=new android.os.Handler(protectedAudioThread.getLooper());}
            protectedSource=source;
            protectedAudio.post(()->{
                if(protectedSource!=source)return;
                try{
                    android.media.MediaPlayer player=new android.media.MediaPlayer();protectedPlayer=player;
                    player.setAudioAttributes(new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build());
                    player.setOnPreparedListener(p->{if(protectedSource!=source||protectedPlayer!=p)return;
                        screenOn(op,()->{if(protectedSource!=source)return;
                            label("Ready to play",16);
                            button("Play / pause",()->protectedControl(source,p,()->{if(p.isPlaying())p.pause();else p.start();}));
                            button("Back 15 seconds",()->protectedControl(source,p,()->p.seekTo(Math.max(0,p.getCurrentPosition()-15000))));
                            button("Forward 15 seconds",()->protectedControl(source,p,()->p.seekTo(Math.min(p.getDuration(),p.getCurrentPosition()+15000))));
                        });
                    });
                    player.setOnErrorListener((p,what,extra)->{if(protectedSource==source&&protectedPlayer==p){screenOn(op,()->{stopProtected();label("Audio access unavailable. Recheck membership and try again.",16);});}return true;});
                    player.setOnCompletionListener(p->{if(protectedSource==source&&protectedPlayer==p){screenOn(op,()->{stopProtected();label("Playback finished.",16);});}});
                    player.setDataSource(source);player.prepareAsync();
                }catch(Exception e){screenOn(op,()->{if(protectedSource==source){stopProtected();label("Audio could not be started.",16);}});}
            });
            button("Stop",()->{stopProtected();label("Playback stopped.",16);});
        }catch(Exception e){stopProtected();label("Audio could not be started.",16);}
    }
    private void protectedControl(ReaderProtectedDataSource source,android.media.MediaPlayer player,Runnable action){
        if(protectedAudio!=null)protectedAudio.post(()->{if(protectedSource==source&&protectedPlayer==player)try{action.run();}catch(Exception ignored){}});
    }
    private void stopProtected(){
        ReaderProtectedDataSource source=protectedSource;protectedSource=null;if(source!=null)source.close();
        if(protectedAudio!=null)protectedAudio.post(()->{android.media.MediaPlayer player=protectedPlayer;protectedPlayer=null;if(player!=null){try{player.release();}catch(Exception ignored){}}});
    }
    @Override protected void onStop(){stopProtected();if(storeVisible){generation.incrementAndGet();screen("Cart review paused");button("Reload cart",this::storeCart); }resumeInbox=inboxVisible;if(resumeInbox){generation.incrementAndGet();stopInbox();screen("Notifications paused");}super.onStop();}
    @Override protected void onResume(){super.onResume();if(resumeInbox){resumeInbox=false;inbox(null);}}
    private void podcasts(){
        int op=generation.incrementAndGet();screen("Loading podcasts");nav();
        io.submit(()->{try{
            JSONArray episodes=new JSONArray(fetch("podcasts","",null).body);
            screenOn(op,()->{screen("Public podcasts");nav();if(episodes.length()==0)label("No public local audio yet.",16);
                for(int i=0;i<Math.min(20,episodes.length());i++){JSONObject episode=episodes.optJSONObject(i);if(episode==null||!matches(episode,false)||!"public".equals(episode.optString("visibility")))continue;String media=episode.optString("audioPath");if(!media.matches("/media/[0-9a-fA-F-]{36}"))continue;button("Play "+episode.optString("title","Episode"),()->play(media,episode.optString("title","Episode")));}
                button("Pause / resume",()->audioAction("TOGGLE"));
                button("Stop",()->audioAction("STOP"));
            });
        }catch(Exception e){screenOn(op,()->{screen("Podcasts unavailable");nav();});}});
    }
    private void play(String path,String title){
        if(!hasFeature("podcasts")||!path.matches("/media/[0-9a-fA-F-]{36}"))return;
        try{
            Intent intent=new Intent(this,ReaderAudioService.class).setAction("PLAY").putExtra("path",path).putExtra("title",title.substring(0,Math.min(200,title.length())));
            startForegroundService(intent);
        }catch(Exception ignored){label("Audio could not be started.",16);}
    }
    private void audioAction(String action){try{startService(new Intent(this,ReaderAudioService.class).setAction(action));}catch(Exception ignored){}}
    @Override protected void onDestroy(){stopInbox();inboxIo.shutdownNow();stopProtected();if(protectedAudioThread!=null)protectedAudioThread.quitSafely();super.onDestroy();generation.incrementAndGet();io.shutdownNow();privateIo.shutdownNow();if(session!=null)session.dispose();}
    private void screenOn(int op,Runnable task){runOnUiThread(()->{if(!isFinishing()&&!isDestroyed()&&generation.get()==op)task.run();});}
    private static String read(InputStream in,int max)throws IOException{try(InputStream stream=in){ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] buf=new byte[4096];int n;while((n=stream.read(buf))!=-1){if(out.size()+n>max)throw new IOException("Reader response too large");out.write(buf,0,n);}return new String(out.toByteArray(),StandardCharsets.UTF_8);}}
    private static final class Reply{final int status;final String body,etag;Reply(int s,String b,String e){status=s;body=b;etag=e;}}
    private Reply fetch(String action,String query,String etag)throws Exception{
        if(!action.matches("articles|article|search|podcasts"))throw new IOException("Unknown action");
        URL url=new URL(endpoint+action+(query.isEmpty()?"":"?"+query));
        URI base=new URI(origin);
        if(!"https".equals(url.getProtocol())||!base.getHost().equals(url.getHost())||url.getPort()!=-1)throw new IOException("Cross-origin request");
        javax.net.ssl.HttpsURLConnection connection=(javax.net.ssl.HttpsURLConnection)url.openConnection();
        connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(8000);connection.setReadTimeout(8000);connection.setRequestProperty("Accept","application/json");if(etag!=null)connection.setRequestProperty("If-None-Match",etag);
        try{int status=connection.getResponseCode();if(status==304||status==404)return new Reply(status,"",connection.getHeaderField("ETag"));if(status!=200)throw new IOException("Public reader unavailable");return new Reply(status,read(connection.getInputStream(),MAX),connection.getHeaderField("ETag"));}finally{connection.disconnect();}
    }
}
`

const audioService = `package org.renegade.nativeapp;

import android.app.*;
import android.content.Intent;
import android.media.*;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.IBinder;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;

public final class ReaderAudioService extends Service {
    private static final String CHANNEL="renegade_public_audio";
    private static final int NOTICE=101;
    private MediaPlayer player;
    private MediaSession session;
    private AudioManager manager;
    private AudioFocusRequest focus;
    private String title="Public podcast",activePath;
    private boolean prepared,playing,vacantResume;
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onCreate(){
        super.onCreate();
        NotificationManager notifications=getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"Podcast playback",NotificationManager.IMPORTANCE_LOW));
        manager=getSystemService(AudioManager.class);
        session=new MediaSession(this,"Renegade public podcast");
        session.setCallback(new MediaSession.Callback(){
            @Override public void onPlay(){resume();}
            @Override public void onPause(){pause(false);}
            @Override public void onStop(){stopSelf();}
            @Override public void onSeekTo(long position){if(prepared&&player!=null)try{player.seekTo((int)Math.max(0,Math.min(position,player.getDuration())));state();}catch(IllegalStateException ignored){stopSelf();}}
        });
        session.setActive(true);
        focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attributes()).setOnAudioFocusChangeListener(this::focusChanged).setWillPauseWhenDucked(true).build();
    }
    private AudioAttributes attributes(){return new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent==null){stopSelf();return START_NOT_STICKY;}
        String action=intent.getAction();
        if("STOP".equals(action)){stopSelf();return START_NOT_STICKY;}
        if("TOGGLE".equals(action)){if(player==null)stopSelf();else if(playing)pause(false);else resume();return START_NOT_STICKY;}
        if(!"PLAY".equals(action)){stopSelf();return START_NOT_STICKY;}
        try{
            String path=intent.getStringExtra("path");
            if(path==null||!path.matches("/media/[0-9a-fA-F-]{36}"))throw new IllegalArgumentException();
            JSONObject spec=readSpec();String origin=spec.getString("origin");URI uri=new URI(origin);
            if(!"https".equals(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null||uri.getPort()!=-1||!"".equals(uri.getRawPath())||uri.getQuery()!=null||uri.getFragment()!=null||!"reader".equals(spec.getString("audience")))throw new IllegalArgumentException();
            boolean podcasts=false;org.json.JSONArray features=spec.getJSONArray("features");for(int i=0;i<features.length();i++)if("podcasts".equals(features.optString(i)))podcasts=true;
            if(!podcasts)throw new IllegalArgumentException();
            String requestedTitle=intent.getStringExtra("title");if(requestedTitle!=null)title=requestedTitle.substring(0,Math.min(200,requestedTitle.length()));
            startForeground(NOTICE,notification());
            if(path.equals(activePath)&&prepared){resume();return START_NOT_STICKY;}
            releasePlayer();
            activePath=path;
            player=new MediaPlayer();player.setAudioAttributes(attributes());player.setDataSource(origin+path);
            player.setOnPreparedListener(p->{if(p==player){prepared=true;resume();}});
            player.setOnCompletionListener(p->{if(p==player)stopSelf();});
            player.setOnErrorListener((p,w,e)->{if(p==player)stopSelf();return true;});
            player.prepareAsync();
        }catch(Exception ignored){stopSelf();}
        return START_NOT_STICKY;
    }
    private JSONObject readSpec()throws Exception{
        try(InputStream in=getAssets().open("app-spec.json")){ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] b=new byte[2048];int n;while((n=in.read(b))!=-1){if(out.size()+n>65536)throw new IllegalArgumentException();out.write(b,0,n);}return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));}
    }
    private void focusChanged(int change){
        if(change==AudioManager.AUDIOFOCUS_LOSS){stopSelf();}
        else if(change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT||change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK){vacantResume=playing;pause(true);}
        else if(change==AudioManager.AUDIOFOCUS_GAIN&&vacantResume){vacantResume=false;resume();}
    }
    private void resume(){if(!prepared||player==null)return;try{if(manager.requestAudioFocus(focus)!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED){pause(false);return;}player.start();playing=true;vacantResume=false;state();}catch(IllegalStateException e){stopSelf();}}
    private void pause(boolean keepFocus){if(!prepared||player==null)return;try{if(playing)player.pause();playing=false;if(!keepFocus){vacantResume=false;manager.abandonAudioFocusRequest(focus);}state();}catch(IllegalStateException e){stopSelf();}}
    private PendingIntent action(String action,int code){return PendingIntent.getService(this,code,new Intent(this,ReaderAudioService.class).setAction(action),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);}
    private Notification notification(){
        Intent launch=new Intent(this,MainActivity.class);PendingIntent open=PendingIntent.getActivity(this,10,launch,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this,CHANNEL).setContentTitle(title).setContentText(playing?"Playing public podcast":"Podcast controls").setSmallIcon(android.R.drawable.ic_media_play).setContentIntent(open)
            .addAction(new Notification.Action.Builder(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play,playing?"Pause":"Play",action("TOGGLE",11)).build())
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,"Stop",action("STOP",12)).build())
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0,1)).setVisibility(Notification.VISIBILITY_PUBLIC).build();
    }
    private void state(){
        if(session==null)return;
        long position=0;try{if(prepared&&player!=null)position=player.getCurrentPosition();}catch(Exception ignored){}
        session.setPlaybackState(new PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY|PlaybackState.ACTION_PAUSE|PlaybackState.ACTION_PLAY_PAUSE|PlaybackState.ACTION_STOP|PlaybackState.ACTION_SEEK_TO).setState(playing?PlaybackState.STATE_PLAYING:PlaybackState.STATE_PAUSED,position,playing?1f:0f).build());
        session.setMetadata(new android.media.MediaMetadata.Builder().putString(android.media.MediaMetadata.METADATA_KEY_TITLE,title).build());
        getSystemService(NotificationManager.class).notify(NOTICE,notification());
    }
    private void releasePlayer(){if(player!=null){player.release();player=null;}prepared=false;playing=false;vacantResume=false;activePath=null;}
    @Override public void onDestroy(){releasePlayer();if(manager!=null&&focus!=null)manager.abandonAudioFocusRequest(focus);if(session!=null){session.setActive(false);session.release();session=null;}stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();}
}
`
