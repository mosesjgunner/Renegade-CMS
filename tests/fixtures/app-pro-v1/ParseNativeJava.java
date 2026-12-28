import java.io.File;
import java.util.*;
import javax.tools.*;
import com.sun.source.util.JavacTask;
public class ParseNativeJava {
  public static void main(String[] args) throws Exception {
    JavaCompiler compiler=ToolProvider.getSystemJavaCompiler();
    if(compiler==null) throw new IllegalStateException("Compiler unavailable");
    DiagnosticCollector<JavaFileObject> diagnostics=new DiagnosticCollector<>();
    try(StandardJavaFileManager fm=compiler.getStandardFileManager(diagnostics,null,null)){
      JavacTask task=(JavacTask)compiler.getTask(null,fm,diagnostics,List.of("-source","17","-proc:none"),null,fm.getJavaFileObjectsFromStrings(Arrays.asList(args)));
      int count=0;for(var unit:task.parse())count++;
      for(var d:diagnostics.getDiagnostics())System.out.println(d.getKind()+" "+d.getMessage(Locale.ROOT)+" line "+d.getLineNumber());
      if(diagnostics.getDiagnostics().stream().anyMatch(d->d.getKind()==Diagnostic.Kind.ERROR))System.exit(1);
      System.out.println("Java 17 grammar parsed "+count+" generated sources (syntax only; no Android type resolution).");
    }
  }
}
