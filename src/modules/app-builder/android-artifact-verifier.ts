/** Static JDK 17 source. No user-controlled source, paths or command arguments
 * enter Gradle from this verifier. JarFile verification consumes every signed
 * bundle entry before checking its leaf certificate. APK signing is separately
 * verified by the pinned SDK's apksigner; this also validates the frozen spec. */
export const androidArtifactVerifierJava = `import java.io.*;
import java.security.*;
import java.util.*;
import java.util.jar.*;
import java.util.zip.*;
class VerifyAndroidArtifact {
  static String sha(byte[] bytes) throws Exception {
    return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
  }
  // Bounded parser for AAPT2's protobuf XML root only, not a general XML
  // or resource-table parser. Schema: AOSP tools/aapt2/Resources.proto,
  // XmlNode, XmlElement, XmlAttribute, Item and Primitive.
  record Field(int number, int wire, byte[] bytes, long value) {}
  static long varint(byte[] bytes, int[] cursor) {
    long result = 0;
    for (int shift = 0; shift < 64; shift += 7) {
      if (cursor[0] >= bytes.length) throw new SecurityException("Truncated manifest varint");
      int b = bytes[cursor[0]++] & 255;
      if (shift == 63 && b > 1) throw new SecurityException("Manifest varint overflow");
      result |= ((long)(b & 127)) << shift;
      if ((b & 128) == 0) return result;
    }
    throw new SecurityException("Invalid manifest varint");
  }
  static List<Field> fields(byte[] bytes) {
    if (bytes.length > 1024 * 1024) throw new SecurityException("Manifest exceeds bounds");
    List<Field> out = new ArrayList<>();
    int[] cursor = {0};
    while (cursor[0] < bytes.length) {
      long tag = varint(bytes, cursor), number = tag >>> 3;
      int wire = (int)(tag & 7);
      if (number == 0 || number > 536870911 || out.size() >= 4096)
        throw new SecurityException("Invalid manifest field");
      if (wire == 0) out.add(new Field((int)number, wire, null, varint(bytes, cursor)));
      else if (wire == 2 || wire == 1 || wire == 5) {
        long length = wire == 2 ? varint(bytes, cursor) : (wire == 1 ? 8 : 4);
        if (length < 0 || length > bytes.length - cursor[0]) throw new SecurityException("Manifest field exceeds bounds");
        int end = cursor[0] + (int)length;
        out.add(new Field((int)number, wire, Arrays.copyOfRange(bytes,cursor[0],end),0));
        cursor[0] = end;
      } else throw new SecurityException("Unsupported manifest wire type");
    }
    return out;
  }
  static Field only(List<Field> fields, int number, int wire, boolean required) {
    Field found = null;
    for (var f : fields) if (f.number() == number) {
      if (found != null || f.wire() != wire) throw new SecurityException("Ambiguous manifest field");
      found = f;
    }
    if (required && found == null) throw new SecurityException("Missing manifest field");
    return found;
  }
  static String str(List<Field> fields, int number, boolean required) {
    Field f = only(fields,number,2,required);
    return f == null ? "" : new String(f.bytes(),java.nio.charset.StandardCharsets.UTF_8);
  }
  static void verifyBundleIdentity(byte[] manifest, String[] args) {
    var root = fields(manifest);
    var element = fields(only(root,1,2,true).bytes());
    if (!str(element,3,true).equals("manifest") || !str(element,2,false).isEmpty() ||
        only(root,2,2,false) != null) throw new SecurityException("Invalid bundle root");
    String android = "http://schemas.android.com/apk/res/android";
    Set<String> checked = new HashSet<>();
    for (var f : element) if (f.number() == 4) {
      if (f.wire() != 2) throw new SecurityException("Invalid bundle attribute");
      var attribute = fields(f.bytes());
      String namespace = str(attribute,1,false), name = str(attribute,2,true);
      if (name.equals("package") && namespace.isEmpty()) {
        if (!checked.add(name) || !str(attribute,3,true).equals(args[4]) ||
            only(attribute,6,2,false) != null) throw new SecurityException("Bundle package mismatch");
      } else if (name.equals("versionCode") && namespace.equals(android)) {
        if (!checked.add(name) || !str(attribute,3,true).equals(args[5]))
          throw new SecurityException("Bundle version code mismatch");
        var item = fields(only(attribute,6,2,true).bytes());
        var primitive = fields(only(item,7,2,true).bytes());
        if (item.size() != 1 || primitive.size() != 1 ||
            only(primitive,6,0,true).value() != Long.parseLong(args[5]))
          throw new SecurityException("Bundle compiled version code mismatch");
      } else if (name.equals("versionName") && namespace.equals(android)) {
        if (!checked.add(name) || !str(attribute,3,true).equals(args[6]) ||
            only(attribute,6,2,false) != null) throw new SecurityException("Bundle version name mismatch");
      }
    }
    if (checked.size() != 3) throw new SecurityException("Bundle package/version fields missing");
  }
  public static void main(String[] args) throws Exception {
    boolean bundle = args[1].equals("aab") || args[1].equals("unsigned-aab");
    boolean requireSignature = args[1].equals("aab");
    try (ZipFile zip = requireSignature ? new JarFile(args[0], true) : new ZipFile(args[0])) {
      String prefix = bundle ? "base/" : "";
      String manifest = bundle ? prefix + "manifest/AndroidManifest.xml" : "AndroidManifest.xml";
      String dex = bundle ? prefix + "dex/classes.dex" : "classes.dex";
      String spec = prefix + "assets/app-spec.json";
      if (zip.getEntry(manifest) == null || zip.getEntry(dex) == null || zip.getEntry(spec) == null ||
          (bundle && zip.getEntry("BundleConfig.pb") == null)) throw new SecurityException("Artifact structure mismatch");
      Set<String> names = new HashSet<>();
      long total = 0;
      int signed = 0;
      var entries = zip.entries();
      while (entries.hasMoreElements()) {
        var e = entries.nextElement();
        if (e.getName().length() > 1024 || names.size() >= 10000 || !names.add(e.getName()))
          throw new SecurityException("Duplicate or excessive artifact entries");
        if (e.isDirectory()) continue;
        if (e.getSize() < 0 || e.getSize() > 64L * 1024 * 1024) throw new SecurityException("Artifact entry exceeds bounds");
        try (InputStream in = zip.getInputStream(e)) {
          byte[] data = in.readNBytes((int)e.getSize() + 1);
          total += data.length;
          if (data.length != e.getSize() || total > 128L * 1024 * 1024) throw new SecurityException("Artifact expansion exceeds bounds");
          if (e.getName().equals(spec) && (data.length > 65537 || !sha(data).equals(args[3]))) throw new SecurityException("Frozen AppSpec mismatch");
          if (bundle && e.getName().equals(manifest) && args.length == 7) verifyBundleIdentity(data,args);
          // Only the JAR signature metadata itself is exempt. Other files
          // under META-INF must be signed just like the application payload.
          String upper = e.getName().toUpperCase(Locale.ROOT);
          boolean signatureMetadata = upper.equals("META-INF/MANIFEST.MF") ||
              upper.matches("META-INF/[A-Z0-9_-]{1,8}\\\\.(SF|RSA|DSA|EC)");
          if (bundle && !requireSignature && signatureMetadata) throw new SecurityException("Unexpected unsigned bundle signature metadata");
          if (requireSignature && !signatureMetadata) {
            var signers = ((JarEntry)e).getCodeSigners();
            if (signers == null || signers.length != 1 || !sha(signers[0].getSignerCertPath().getCertificates().get(0).getEncoded()).equals(args[2]))
              throw new SecurityException("Bundle signer fingerprint mismatch");
            signed++;
          }
        }
      }
      if (requireSignature && signed < 5) throw new SecurityException("Bundle is incomplete");
      System.out.println("Verified artifact structure, frozen snapshot and signature boundary");
    }
  }
}
`
