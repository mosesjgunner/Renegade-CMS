import javax.tools.ToolProvider;
public class CompileNativeFixture {
  public static void main(String[] args) {
    var compiler=ToolProvider.getSystemJavaCompiler();
    if(compiler==null)throw new IllegalStateException("Existing Java compiler not available.");
    int status=compiler.run(null,System.out,System.err,args);
    if(status!=0)System.exit(status);
  }
}
