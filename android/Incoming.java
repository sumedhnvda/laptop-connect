package app.laptopconnect;

import android.app.Activity;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import org.json.*;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;

// Only user-selected streams enter this queue. Web content gets opaque IDs,
// never Android URIs, arbitrary network destinations or the app cookie.
final class Incoming {
    static final int PICK = 81;
    private final Activity activity;
    private final WebView web;

    private final Map<String,Item> queue = Collections.synchronizedMap(new LinkedHashMap<>());


    private static final class Item {
        final String id = UUID.randomUUID().toString();
        Uri uri;
        byte[] text;
        long size = -1;
        String name;
        boolean persistent;
    }
    static String sanitizeName(String raw) {
        if (raw == null) return "Shared file";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int idx = 0; idx < raw.length(); idx++) {
            char c = raw.charAt(idx);
            if (c < 0x20 || c == 0x7f) continue;
            sb.append((c == '/' || c == '\\') ? '_' : c);
        }
        String clean = sb.toString().trim();
        while (clean.startsWith(".")) clean = clean.substring(1).trim();
        if (clean.isEmpty()) return "Shared file";
        byte[] utf8 = clean.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        if (utf8.length <= 240) return clean;
        int dot = clean.lastIndexOf('.');
        String ext = (dot > 0 && dot < clean.length() - 1) ? clean.substring(dot) : "";
        int extBytes = ext.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        String base = (extBytes > 0 && extBytes <= 40) ? clean.substring(0, dot) : clean;
        int maxBase = (extBytes > 0 && extBytes <= 40) ? 240 - extBytes : 240;
        StringBuilder clipped = new StringBuilder();
        int bytes = 0;
        for (int i = 0; i < base.length(); ) {
            int cp = base.codePointAt(i);
            int len = Character.charCount(cp);
            String piece = base.substring(i, i + len);
            int blen = piece.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
            if (bytes + blen > maxBase) break;
            clipped.append(piece);
            bytes += blen;
            i += len;
        }
        String res = (clipped.toString().trim() + (extBytes > 0 && extBytes <= 40 ? ext : "")).trim();
        while (res.startsWith(".")) res = res.substring(1).trim();
        return res.isEmpty() ? "Shared file" : res;
    }

    Incoming(Activity a, WebView w, String origin, String cookie) {
        this.activity=a; this.web=w;
    }

    @JavascriptInterface public String model() { return Build.MODEL; }
    @JavascriptInterface public void choose() {
        activity.runOnUiThread(() -> {
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try { activity.startActivityForResult(picker, PICK); }
            catch (ActivityNotFoundException e) { notice("No file picker available."); }
        });
    }
    private void notice(String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity, text, Toast.LENGTH_LONG).show());
    }
    private void emit(String type, JSONObject data) {
        activity.runOnUiThread(() -> {
            if (!activity.isDestroyed()) web.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('"+type+"',{detail:JSON.parse("+
                JSONObject.quote(data.toString())+")}))",null);
        });
    }
    void receive(Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_MAIN.equals(action)) return;
        boolean multi = Intent.ACTION_SEND_MULTIPLE.equals(action);
        boolean share = multi || Intent.ACTION_SEND.equals(action);
        Set<Uri> streams = new LinkedHashSet<>();
        try {
            if (multi) {
                ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) streams.addAll(list);
            } else if (share) {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) streams.add(uri);
            } else if (intent.getData() != null) streams.add(intent.getData());
            ClipData clip = intent.getClipData();
            if (clip != null) for (int i=0;i<clip.getItemCount();i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) streams.add(uri);
            }
            CharSequence text = share ? intent.getCharSequenceExtra(Intent.EXTRA_TEXT) : null;
            if (streams.isEmpty() && text != null && text.length()>0) {
                Item i=new Item();
                i.text=text.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
                i.size=i.text.length; i.name="Shared text.txt";
                queue.put(i.id,i);
                emit("lc-incoming",new JSONObject());
                return;
            }
            if (streams.isEmpty()) return;
            new Thread(() -> {
                for (Object value:streams) {
                    if (!(value instanceof Uri) || !"content".equals(((Uri)value).getScheme())) {
                        notice("Choose a file from your phone."); continue;
                    }
                    Item i=new Item(); i.uri=(Uri)value;
                    if(!share)try {
                        activity.getContentResolver().takePersistableUriPermission(i.uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        i.persistent=true;
                    } catch(Exception ignored){}
                    try (Cursor cursor=activity.getContentResolver().query(i.uri,
                        new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE},null,null,null)) {
                        if (cursor!=null && cursor.moveToFirst()) {
                            int name=cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                            int size=cursor.getColumnIndex(OpenableColumns.SIZE);
                            if (name>=0) i.name=cursor.getString(name);
                            if (size>=0 && !cursor.isNull(size)) i.size=cursor.getLong(size);
                        }
                    } catch (Exception ignored) {}
                    i.name=sanitizeName(i.name);
                    queue.put(i.id,i);
                }
                emit("lc-incoming",new JSONObject());
            },"incoming-files").start();
        } catch (RuntimeException e) { notice("Couldn’t read this share. Choose the files in Laptop Connect."); }
    }

    @JavascriptInterface public String items() {
        JSONArray list=new JSONArray();
        synchronized(queue) {
            for (Item i:queue.values()) try {
                list.put(new JSONObject().put("id",i.id).put("name",i.name).put("size",i.size));
            } catch (JSONException ignored) {}
        }
        return list.toString();
    }
    @JavascriptInterface public void remove(String id) { queue.remove(id); }

    @JavascriptInterface public boolean enqueue(String id,String target,String folder){
        Item item=queue.get(id);
        if(item==null)return false;
        try {
            JSONObject j=Tasks.task("Upload",target,folder,item.name);
            j.put("size",item.size).put("uri",item.uri==null?null:item.uri.toString())
                .put("stage",!item.persistent||item.size<0);
            if(item.text!=null){
                try(FileOutputStream f=new FileOutputStream(Tasks.source(activity,j))){f.write(item.text);}
                j.put("local",true).put("stage",false);
            }
            Tasks.add(activity,j);
            queue.remove(id);
            TransferService.kick(activity);
            return true;
        } catch(Exception e){ return false; }
    }
}
