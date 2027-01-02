import app.taptalk.Relay;
import java.io.*;

public class Main {
    public static void main(final String[] args) throws Exception {
        new Relay(new Relay.Assets() {
            public InputStream open(String p) throws IOException { return new FileInputStream(new File(args[0], p)); }
        }).start("0.0.0.0", args.length > 1 ? Integer.parseInt(args[1]) : 8787);
        Thread.currentThread().join();
    }
}
