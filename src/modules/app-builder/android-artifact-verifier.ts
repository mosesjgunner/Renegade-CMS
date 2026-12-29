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
  public static void main(String[] args) throws Exception {
    boolean bundle = args[1].equals("aab");
    try (ZipFile zip = bundle ? new JarFile(args[0], true) : new ZipFile(args[0])) {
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
        if (!names.add(e.getName())) throw new SecurityException("Duplicate artifact entry");
        if (e.isDirectory()) continue;
        if (e.getSize() < 0 || e.getSize() > 64L * 1024 * 1024) throw new SecurityException("Artifact entry exceeds bounds");
        try (InputStream in = zip.getInputStream(e)) {
          byte[] data = in.readNBytes((int)e.getSize() + 1);
          total += data.length;
          if (data.length != e.getSize() || total > 128L * 1024 * 1024) throw new SecurityException("Artifact expansion exceeds bounds");
          if (e.getName().equals(spec) && (data.length > 65537 || !sha(data).equals(args[3]))) throw new SecurityException("Frozen AppSpec mismatch");
          if (bundle && !e.getName().startsWith("META-INF/")) {
            var signers = ((JarEntry)e).getCodeSigners();
            if (signers == null || signers.length != 1 || !sha(signers[0].getSignerCertPath().getCertificates().get(0).getEncoded()).equals(args[2]))
              throw new SecurityException("Bundle signer fingerprint mismatch");
            signed++;
          }
        }
      }
      if (bundle && signed < 5) throw new SecurityException("Bundle is incomplete");
      System.out.println("Verified artifact structure, frozen snapshot and signature boundary");
    }
  }
}
`
