package org.renegade.nativeapp;

public final class NativePkceFixture {
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("Native PKCE case failed");
    }
    public static void main(String[] args) throws Exception {
        String callback = "com.example.reader:/oauth2redirect";
        ReaderPkce pkce = new ReaderPkce(callback);
        check(ReaderPkce.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").equals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"));
        long now=1000;
        String code=ReaderPkce.random();
        ReaderPkce.Attempt a=pkce.begin(now);
        String link=callback+"?code="+code+"&state="+a.state;
        ReaderPkce.Claim accepted=pkce.claim(link,now+1);
        check(accepted!=null&&accepted.code.equals(code)&&accepted.state.equals(a.state));
        check(ReaderPkce.challenge(accepted.verifier).equals(a.challenge));
        check(pkce.claim(link,now+2)==null);
        a=pkce.begin(now);check(pkce.claim(callback+"?code="+code+"&state="+ReaderPkce.random(),now+1)==null);
        check(pkce.claim(callback+"?code="+code+"&state="+a.state,now+2)==null);
        a=pkce.begin(now);check(pkce.claim(callback+"?state="+a.state+"&code="+code+"&code="+code,now+1)==null);
        a=pkce.begin(now);check(pkce.claim(callback+"?code="+code+"&state="+a.state,now+300000)==null);
        a=pkce.begin(now);check(pkce.claim(callback+"?code="+code+"&state="+a.state+"#fragment",now+1)==null);
        a=pkce.begin(now);check(pkce.claim("com.example.other:/oauth2redirect?code="+code+"&state="+a.state,now+1)==null);
        a=pkce.begin(now);pkce.clear();check(pkce.claim(callback+"?code="+code+"&state="+a.state,now+1)==null);
        System.out.println("PASS PKCE RFC vector, proof binding, single-use, mismatch, duplicate, expiry, fragment, cross-app and clearing.");
    }
}
