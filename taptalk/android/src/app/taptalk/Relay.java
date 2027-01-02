package app.taptalk;

import java.io.*;
import java.net.*;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONArray;
import org.json.JSONObject;

/** Signaling relay + static file server. Same protocol as server/relay.js. No Android imports. */
public final class Relay {
    public interface Assets { InputStream open(String path) throws IOException; }

    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final int MAX_MSG = 128 * 1024;
    private static final long MAX_TX_MS = 46000;
    private static final List<String> CHANNELS =
            Arrays.asList("ALL", "CH-01", "CH-02", "CH-03", "CH-04", "CH-05", "CH-06", "CH-07", "CH-08");

    private final Assets assets;
    private ServerSocket server;
    private ScheduledExecutorService timers;
    private final Object lock = new Object();
    private final Set<Conn> conns = new HashSet<Conn>();
    private final Map<String, Room> rooms = new HashMap<String, Room>();

    public Relay(Assets assets) { this.assets = assets; }

    /** bind = "127.0.0.1" to serve only this phone, "0.0.0.0" to host a room. */
    public synchronized void start(String bind, int port) throws IOException {
        if (server != null) return;
        final ServerSocket s = new ServerSocket();
        s.setReuseAddress(true);
        s.bind(new InetSocketAddress(bind, port));
        server = s;
        timers = Executors.newSingleThreadScheduledExecutor();
        timers.scheduleWithFixedDelay(new Runnable() {
            public void run() {
                synchronized (lock) {
                    for (Conn c : new ArrayList<Conn>(conns))
                        if (System.currentTimeMillis() - c.seen > 10000) c.close();
                }
            }
        }, 2, 2, TimeUnit.SECONDS);
        daemon(new Runnable() {
            public void run() {
                while (!s.isClosed()) {
                    try { final Socket socket = s.accept(); daemon(new Conn(socket)); }
                    catch (IOException e) { /* closed by stop() */ }
                }
            }
        });
    }

    public synchronized void stop() {
        if (server == null) return;
        try { server.close(); } catch (IOException ignored) { }
        server = null;
        timers.shutdownNow();
        synchronized (lock) {
            for (Conn c : new ArrayList<Conn>(conns)) c.close();
            rooms.clear();
        }
    }

    public static List<String> lanIps() {
        List<String> hotspot = new ArrayList<String>(), other = new ArrayList<String>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                String name = n.getName();
                // Mobile data and VPN addresses are useless to hotspot clients.
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("dummy")) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses())) {
                    // Some hotspots use ranges outside 10/172/192.168, so accept any usable IPv4.
                    if (!(a instanceof Inet4Address) || a.isLinkLocalAddress()) continue;
                    boolean ap = name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("softap") || name.equals("wlan1");
                    (ap ? hotspot : other).add(a.getHostAddress());
                }
            }
        } catch (Exception ignored) { }
        hotspot.addAll(other);
        return hotspot;
    }

    private static void daemon(Runnable r) { Thread t = new Thread(r); t.setDaemon(true); t.start(); }

    private static final class Floor {
        String txId, id, name, channel;
        ScheduledFuture<?> timer;
        JSONObject json() throws Exception {
            return new JSONObject().put("txId", txId).put("id", id).put("name", name).put("channel", channel);
        }
    }
    private static final class Room {
        final Map<String, Conn> peers = new LinkedHashMap<String, Conn>();
        final Map<String, Floor> floors = new LinkedHashMap<String, Floor>();
    }

    private final class Conn implements Runnable {
        final Socket socket;
        volatile long seen = System.currentTimeMillis();
        volatile boolean dead;
        String pin, id, name, channel;
        boolean busy;
        // A writer thread per client, so one unreachable phone never stalls the others.
        final BlockingQueue<byte[]> out = new LinkedBlockingQueue<byte[]>(500);

        Conn(Socket socket) { this.socket = socket; }

        public void run() {
            try {
                socket.setTcpNoDelay(true);
                socket.setSoTimeout(15000);
                InputStream in = new BufferedInputStream(socket.getInputStream());
                String request = line(in), key = null;
                for (String h; (h = line(in)).length() > 0; ) {
                    if (h.toLowerCase(Locale.ROOT).startsWith("sec-websocket-key:")) key = h.substring(18).trim();
                }
                if (key == null) serve(request); else websocket(in, key);
            } catch (Exception ignored) {
            } finally { close(); }
        }

        private String line(InputStream in) throws IOException {
            StringBuilder b = new StringBuilder();
            for (int c; (c = in.read()) != '\n'; ) {
                if (c < 0 || b.length() > 8192) throw new EOFException();
                if (c != '\r') b.append((char) c);
            }
            return b.toString();
        }

        private void serve(String request) throws IOException {
            String[] parts = request.split(" ");
            String path = parts.length > 1 ? parts[1].split("\\?")[0] : "/";
            if (path.equals("/")) path = "/index.html";
            byte[] body = null;
            if (path.matches("/[A-Za-z0-9_-]+\\.[a-z]+")) {
                try {
                    InputStream file = assets.open(path.substring(1));
                    ByteArrayOutputStream buf = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    for (int n; (n = file.read(chunk)) > 0; ) buf.write(chunk, 0, n);
                    file.close();
                    body = buf.toByteArray();
                } catch (IOException notFound) { body = null; }
            }
            String type = path.endsWith(".html") ? "text/html; charset=utf-8"
                    : path.endsWith(".js") ? "text/javascript; charset=utf-8"
                    : path.endsWith(".css") ? "text/css; charset=utf-8"
                    : path.endsWith(".png") ? "image/png" : "application/json";
            OutputStream o = socket.getOutputStream();
            o.write(("HTTP/1.1 " + (body == null ? "404 Not Found" : "200 OK") + "\r\nContent-Type: " + type
                    + "\r\nContent-Length: " + (body == null ? 0 : body.length)
                    + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n").getBytes(UTF8));
            if (body != null) o.write(body);
            o.flush();
        }

        private void websocket(InputStream raw, String key) throws Exception {
            String accept = base64(MessageDigest.getInstance("SHA-1")
                    .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(UTF8)));
            final OutputStream o = socket.getOutputStream();
            o.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n").getBytes(UTF8));
            o.flush();
            synchronized (lock) { conns.add(this); }
            daemon(new Runnable() {
                public void run() {
                    try { while (!dead) { byte[] f = out.poll(1, TimeUnit.SECONDS); if (f != null) { o.write(f); o.flush(); } } }
                    catch (Exception e) { close(); }
                }
            });
            DataInputStream in = new DataInputStream(raw);
            ByteArrayOutputStream message = new ByteArrayOutputStream();
            while (!dead) {
                int b0 = in.readUnsignedByte(), b1 = in.readUnsignedByte();
                long len = b1 & 0x7f;
                if (len == 126) len = in.readUnsignedShort(); else if (len == 127) len = in.readLong();
                if ((b1 & 0x80) == 0 || len < 0 || len > MAX_MSG) return;
                byte[] mask = new byte[4], body = new byte[(int) len];
                in.readFully(mask);
                in.readFully(body);
                for (int i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
                int op = b0 & 0x0f;
                if (op == 8) return;
                if (op == 9) { out.offer(frame(10, body)); continue; }
                if (op == 10) continue;
                message.write(body);
                if (message.size() > MAX_MSG) return;
                if ((b0 & 0x80) == 0) continue;
                String text = new String(message.toByteArray(), UTF8);
                message.reset();
                synchronized (lock) {
                    if (dead) return;
                    try { handle(this, new JSONObject(text)); } catch (Exception badMessage) { /* ignore */ }
                }
            }
        }

        void send(JSONObject m) {
            if (!dead && !out.offer(frame(1, m.toString().getBytes(UTF8)))) close();
        }

        void close() {
            synchronized (lock) {
                if (dead) return;
                dead = true;
                conns.remove(this);
                try { leave(this); } catch (Exception ignored) { }
            }
            try { socket.close(); } catch (IOException ignored) { }
        }

        JSONObject peer() throws Exception {
            return new JSONObject().put("id", id).put("name", name).put("channel", channel).put("busy", busy);
        }
    }

    private static byte[] frame(int op, byte[] p) {
        int n = p.length, h = n < 126 ? 2 : n < 65536 ? 4 : 10;
        byte[] f = new byte[h + n];
        f[0] = (byte) (0x80 | op);
        if (h == 2) f[1] = (byte) n;
        else {
            f[1] = (byte) (h == 4 ? 126 : 127);
            for (int i = h - 1, shift = 0; i >= 2; i--, shift += 8) f[i] = (byte) ((long) n >>> shift);
        }
        System.arraycopy(p, 0, f, h, n);
        return f;
    }

    // java.util.Base64 needs Android 8; this keeps Android 7 working.
    private static String base64(byte[] d) {
        String abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < d.length; i += 3) {
            int v = (d[i] & 255) << 16 | (i + 1 < d.length ? (d[i + 1] & 255) << 8 : 0) | (i + 2 < d.length ? d[i + 2] & 255 : 0);
            s.append(abc.charAt(v >>> 18)).append(abc.charAt(v >>> 12 & 63))
             .append(i + 1 < d.length ? abc.charAt(v >>> 6 & 63) : '=')
             .append(i + 2 < d.length ? abc.charAt(v & 63) : '=');
        }
        return s.toString();
    }

    private static String cut(String s, int max) { return s.length() > max ? s.substring(0, max) : s; }

    private void others(Conn c, JSONObject m) {
        Room room = rooms.get(c.pin);
        if (room != null) for (Conn o : new ArrayList<Conn>(room.peers.values())) if (o != c) o.send(m);
    }

    private void release(String pin, String txId) throws Exception {
        Room room = rooms.get(pin);
        Floor f = room == null ? null : room.floors.remove(txId);
        if (f == null) return;
        f.timer.cancel(false);
        JSONObject m = f.json().put("t", "floor").put("state", "release");
        for (Conn c : new ArrayList<Conn>(room.peers.values())) c.send(m);
    }

    private void releaseAllOf(Conn c) throws Exception {
        Room room = rooms.get(c.pin);
        if (room != null) for (Floor f : new ArrayList<Floor>(room.floors.values()))
            if (f.id.equals(c.id)) release(c.pin, f.txId);
    }

    private void leave(Conn c) throws Exception {
        Room room = rooms.get(c.pin);
        if (room == null || room.peers.get(c.id) != c) return;
        releaseAllOf(c);
        room.peers.remove(c.id);
        JSONObject m = new JSONObject().put("t", "peer_leave").put("id", c.id);
        for (Conn o : new ArrayList<Conn>(room.peers.values())) o.send(m);
        if (room.peers.isEmpty()) rooms.remove(c.pin);
    }

    private void handle(final Conn c, JSONObject m) throws Exception {
        c.seen = System.currentTimeMillis();
        String t = m.getString("t");
        if (t.equals("join")) {
            if (c.id != null) return;
            String id = cut(m.optString("id"), 40);
            final String pin = cut(m.optString("room"), 12);
            if (id.isEmpty() || pin.isEmpty()) {
                c.send(new JSONObject().put("t", "error").put("code", "bad_join").put("msg", "Room PIN and id are required"));
                return;
            }
            Room room = rooms.get(pin);
            if (room != null && room.peers.containsKey(id)) room.peers.get(id).close();
            room = rooms.get(pin);
            if (room == null) rooms.put(pin, room = new Room());
            if (room.peers.size() >= 16) {
                c.send(new JSONObject().put("t", "error").put("code", "full").put("msg", "Room is full (16)"));
                return;
            }
            c.pin = pin;
            c.id = id;
            c.name = cut(m.optString("name", "Unit"), 24);
            c.channel = CHANNELS.contains(m.optString("channel")) ? m.optString("channel") : "CH-01";
            JSONArray peers = new JSONArray(), floors = new JSONArray();
            for (Conn o : room.peers.values()) peers.put(o.peer());
            for (Floor f : room.floors.values()) floors.put(f.json());
            c.send(new JSONObject().put("t", "welcome").put("peers", peers).put("floors", floors)
                    .put("hostIps", new JSONArray(lanIps())).put("port", server.getLocalPort())
                    .put("tls", false).put("maxTxMs", MAX_TX_MS));
            room.peers.put(id, c);
            others(c, new JSONObject().put("t", "peer_join").put("peer", c.peer()));
            return;
        }
        if (c.id == null) return;
        Room room = rooms.get(c.pin);
        if (room == null) return;
        if (t.equals("hb")) {
            c.send(new JSONObject().put("t", "hb_ack").put("ts", m.opt("ts")));
        } else if (t.equals("presence")) {
            if (CHANNELS.contains(m.optString("channel"))) c.channel = m.optString("channel");
            c.busy = m.optBoolean("busy");
            others(c, new JSONObject().put("t", "peer_update").put("peer", c.peer()));
        } else if (t.equals("signal") || t.equals("app")) {
            Conn to = room.peers.get(m.optString("to"));
            if (to != null) to.send(new JSONObject().put("t", t).put("from", c.id).put("data", m.opt("data")));
        } else if (t.equals("floor_req")) {
            final String txId = cut(m.optString("txId"), 40), channel = m.optString("channel"), pin = c.pin;
            if (txId.isEmpty() || !CHANNELS.contains(channel)) return;
            releaseAllOf(c);
            for (Floor f : room.floors.values()) {
                if (channel.equals("ALL") || f.channel.equals("ALL") || f.channel.equals(channel)) {
                    c.send(new JSONObject().put("t", "floor_deny").put("txId", txId)
                            .put("holder", new JSONObject().put("id", f.id).put("name", f.name).put("channel", f.channel)));
                    return;
                }
            }
            Floor f = new Floor();
            f.txId = txId; f.id = c.id; f.name = c.name; f.channel = channel;
            f.timer = timers.schedule(new Runnable() {
                public void run() { synchronized (lock) { try { release(pin, txId); } catch (Exception ignored) { } } }
            }, MAX_TX_MS, TimeUnit.MILLISECONDS);
            room.floors.put(txId, f);
            c.send(new JSONObject().put("t", "floor_grant").put("txId", txId).put("channel", channel));
            others(c, f.json().put("t", "floor").put("state", "lock"));
        } else if (t.equals("floor_release")) {
            Floor f = room.floors.get(m.optString("txId"));
            if (f != null && f.id.equals(c.id)) release(c.pin, f.txId);
        } else if (t.equals("leave")) {
            c.close();
        }
    }
}
