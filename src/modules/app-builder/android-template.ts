import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import { domainProofHost } from './settings'

/** Versioned source template only: SDK, wrapper JAR and Gradle dependency cache
 * must be independently provisioned and verified before an APK can be claimed. */
export const androidToolchain = {
  template: 'android-native-java-v1',
  gradle: '8.13',
  gradleDistributionSha256: '20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78',
  gradleWrapperJarSha256: '81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f',
  androidPlugin: '8.13.2',
  compileSdk: 36,
  targetSdk: 36,
  minSdk: 26,
  buildTools: '35.0.0',
  jdk: 17,
} as const
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
// Android string resources recognize backslash escapes and leading resource refs.
// Quoted literal with XML escaping prevents both Android and XML injection.
const androidString = (value: string) =>
  xml(
    '"' +
      value
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
        .replaceAll('\n', '\\n')
        .replaceAll('\r', '\\r') +
      '"',
  )
const forbiddenXml = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/
async function approvedImage(bytes: Buffer, digest: string, square: boolean) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 16 * 1024 * 1024 || sha(bytes) !== digest)
    throw Error('Asset digest mismatch or input too large.')
  const image = sharp(bytes, { limitInputPixels: 25_000_000, failOn: 'error' })
  const metadata = await image.metadata()
  if (
    !['png', 'jpeg', 'webp'].includes(metadata.format ?? '') ||
    (metadata.pages ?? 1) > 1 ||
    !metadata.width ||
    !metadata.height ||
    metadata.width < 512 ||
    metadata.height < 512 ||
    (square && metadata.width !== metadata.height)
  )
    throw Error('Unsupported branded image.')
  return image.rotate().removeAlpha().png({ compressionLevel: 9, adaptiveFiltering: false })
}

export async function renderAndroidProject(input: {
  spec: unknown
  specDigest: string
  icon: Buffer
  splash: Buffer
}) {
  const spec = AppSpecSchema.parse(input.spec)
  const host = domainProofHost(spec.origin)
  if (
    !host ||
    !spec.androidId ||
    sha(canonicalAppJSON(spec)) !== input.specDigest ||
    forbiddenXml.test(spec.name)
  )
    throw Error('Invalid frozen Android snapshot.')
  const image = await approvedImage(input.icon, spec.icon.sha256, true)
  const splash = await approvedImage(input.splash, spec.splash.sha256, false)
  const files: Record<string, Buffer> = {}
  const add = (path: string, value: string | Buffer) => {
    files[path] = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  }
  add(
    'settings.gradle',
    `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }
rootProject.name = 'RenegadeNative'
include ':app'
`,
  )
  add(
    'build.gradle',
    `plugins { id 'com.android.application' version '${androidToolchain.androidPlugin}' apply false }
`,
  )
  add(
    'gradle.properties',
    'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\norg.gradle.daemon=false\nandroid.useAndroidX=false\n',
  )
  add(
    'app/build.gradle',
    `plugins { id 'com.android.application' }
android {
    namespace 'org.renegade.nativeapp'
    compileSdk ${androidToolchain.compileSdk}
    buildToolsVersion '${androidToolchain.buildTools}'
    defaultConfig {
        applicationId '${spec.androidId}'
        minSdk ${androidToolchain.minSdk}
        targetSdk ${androidToolchain.targetSdk}
        versionCode ${spec.versionCode}
        versionName '${spec.versionName}'
    }
    compileOptions { sourceCompatibility JavaVersion.VERSION_17; targetCompatibility JavaVersion.VERSION_17 }
    buildTypes { release { minifyEnabled false } }
}
dependencyLocking { lockAllConfigurations() }
`,
  )
  add(
    'gradle/wrapper/gradle-wrapper.properties',
    `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-${androidToolchain.gradle}-bin.zip
distributionSha256Sum=${androidToolchain.gradleDistributionSha256}
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`,
  )
  add(
    'app/src/main/AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:roundIcon="@mipmap/ic_launcher" android:allowBackup="false" android:usesCleartextTraffic="false" android:theme="@style/AppTheme">
    <activity android:name="org.renegade.nativeapp.MainActivity" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
      <intent-filter android:autoVerify="true"><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="https" android:host="${host}" android:pathPrefix="/articles/"/></intent-filter>
      <intent-filter><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="${spec.androidId}"/></intent-filter>
    </activity>
  </application>
</manifest>
`,
  )
  add(
    'app/src/main/res/values/strings.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<resources><string name="app_name">${androidString(spec.name)}</string></resources>
`,
  )
  add(
    'app/src/main/res/values/colors.xml',
    `<resources><color name="brand_primary">${spec.colors.primary}</color><color name="brand_background">${spec.colors.background}</color><color name="brand_foreground">${spec.colors.foreground}</color></resources>\n`,
  )
  add(
    'app/src/main/res/values/styles.xml',
    '<resources><style name="AppTheme" parent="android:style/Theme.Material.Light.NoActionBar"><item name="android:fontFamily">sans</item><item name="android:windowBackground">@color/brand_background</item><item name="android:colorAccent">@color/brand_primary</item></style></resources>\n',
  )
  add(
    'app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/brand_primary"/><foreground android:drawable="@drawable/ic_launcher_foreground"/></adaptive-icon>\n',
  )
  for (const [density, size] of [
    ['mdpi', 48],
    ['hdpi', 72],
    ['xhdpi', 96],
    ['xxhdpi', 144],
    ['xxxhdpi', 192],
  ] as const) {
    add(
      'app/src/main/res/mipmap-' + density + '/ic_launcher.png',
      await image
        .clone()
        .resize(size, size, { fit: 'contain', background: spec.colors.primary })
        .png()
        .toBuffer(),
    )
  }
  add(
    'app/src/main/res/drawable-nodpi/ic_launcher_foreground.png',
    await image
      .clone()
      .ensureAlpha()
      .resize(264, 264, { fit: 'contain', background: '#00000000' })
      .extend({ top: 84, bottom: 84, left: 84, right: 84, background: '#00000000' })
      .png()
      .toBuffer(),
  )
  add(
    'app/src/main/res/drawable-nodpi/brand_splash.png',
    await splash
      .resize({ width: 720, height: 1280, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer(),
  )
  add('app/src/main/assets/app-spec.json', canonicalAppJSON(spec) + '\n')
  add(
    'app/src/main/assets/fixture.json',
    canonicalAppJSON({
      protocol: { major: 1, minor: 0 },
      audience: spec.audience,
      siteId: spec.siteId,
      appId: spec.appId,
      notice: 'Offline fixture only. Live data and account features are not connected.',
      items:
        spec.audience === 'reader'
          ? [{ title: 'Sample local article', summary: 'This is bundled synthetic content.' }]
          : [{ title: 'Sample staff task', summary: 'This is bundled synthetic content.' }],
    }) + '\n',
  )
  add('app/src/main/java/org/renegade/nativeapp/MainActivity.java', fixtureActivity)
  add('renegade-toolchain.json', canonicalAppJSON(androidToolchain) + '\n')
  const manifest = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }))
  const digest = sha(canonicalAppJSON(manifest))
  add(
    'renegade-inputs.json',
    canonicalAppJSON({
      template: androidToolchain.template,
      specDigest: input.specDigest,
      digest,
      files: manifest,
    }) + '\n',
  )
  return { files, digest, specDigest: input.specDigest }
}

const fixtureActivity = `package org.renegade.nativeapp;

import android.app.Activity;
import android.os.Bundle;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.ImageView;
import android.widget.TextView;
import android.graphics.Color;
import android.view.View;
import org.json.JSONObject;
import org.json.JSONArray;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(16 * getResources().getDisplayMetrics().density);
        body.setPadding(pad, pad, pad, pad);
        body.setBackgroundColor(getColor(R.color.brand_background));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(body);
        scroll.setOnApplyWindowInsetsListener((view,insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(scroll);
        try {
            JSONObject spec = readAsset("app-spec.json");
            JSONObject fixture = readAsset("fixture.json");
            if (!spec.getString("appId").equals(fixture.getString("appId")) || !spec.getString("siteId").equals(fixture.getString("siteId"))) throw new IllegalStateException("Fixture scope mismatch.");
            ImageView splash = new ImageView(this);
            splash.setImageResource(R.drawable.brand_splash);
            splash.setAdjustViewBounds(true);
            splash.setMaxHeight((int)(180 * getResources().getDisplayMetrics().density));
            splash.setContentDescription(getString(R.string.app_name));
            body.addView(splash);
            addText(body,spec.getString("name"),26);
            addText(body,fixture.getString("notice"),16);
            JSONArray items=fixture.getJSONArray("items");
            for(int i=0;i<items.length();i++) {
                JSONObject item=items.getJSONObject(i);
                addText(body,item.getString("title"),20);
                addText(body,item.getString("summary"),16);
            }
        } catch (Exception ignored) {
            addText(body,"The bundled fixture could not be loaded.",16);
        }
        // Incoming links carry no trusted privilege. Real navigation and PKCE are APP-04.
    }
    private JSONObject readAsset(String name) throws Exception {
        try(InputStream in=getAssets().open(name)) {
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] buffer=new byte[4096];
            int n;
            while((n=in.read(buffer))!=-1){
                if(out.size()+n>65536) throw new IllegalArgumentException("Fixture exceeds limit");
                out.write(buffer,0,n);
            }
            return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));
        }
    }
    private void addText(LinearLayout body,String value,int sp) {
        TextView view=new TextView(this);
        view.setTextColor(getColor(R.color.brand_foreground));
        view.setTextSize(sp);
        view.setText(value);
        view.setPadding(0,8,0,8);
        body.addView(view);
    }
}
`
