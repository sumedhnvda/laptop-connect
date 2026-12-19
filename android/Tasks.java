package app.laptopconnect;

import android.app.*;
import android.content.*;
import android.database.Cursor;
import android.net.*;
import android.os.*;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import org.json.*;
import java.net.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

final class Tasks {
    private static final ExecutorService worker=Executors.newSingleThreadExecutor();
    private static final AtomicBoolean pending=new AtomicBoolean();
    private static volatile boolean interrupted,working;
    private static volatile String activeId;
    private static volatile long activeOffset;
    private static volatile long snapshotVersion=1,cachedVersion=-1;
    private static volatile boolean cachedActive,cachedWifi;
    private static volatile String cachedSnapshot;
    private static final int CHUNK=4*1024*1024;
    private static String origin,cookie;
    // Network calls run serially on worker. Bind queued operations to the
    // original approval even after the same computer has been paired again.
    private static JSONObject current;
    static void bump(){snapshotVersion++;}
    static SharedPreferences db(Context c){return c.getSharedPreferences("transfers",0);}
    static File source(Context c,JSONObject j){return new File(c.getFilesDir(),j.optString("id")+".source");}
    static File temp(Context c,JSONObject j){return new File(c.getFilesDir(),j.optString("id")+".part");}
    static JSONObject task(String kind,String target,String path,String name)throws JSONException{
        if(target==null||!target.matches("[-_a-zA-Z0-9]+")||path==null||path.isEmpty())throw new JSONException("Select laptop");
        return new JSONObject().put("id",UUID.randomUUID().toString()).put("kind",kind)
            .put("target",target).put("path",path).put("name",name).put("created",System.currentTimeMillis())
            .put("size",-1).put("offset",0).put("state","Queued");
    }
    static void add(Context c,JSONObject j){
        if(!j.has("grant"))try{j.put("grant",db(c).getString("grant:"+j.optString("target"),""));}catch(JSONException ignored){}
        db(c).edit().putString("j:"+j.optString("id"),j.toString()).apply();
        bump();
    }
    static ArrayList<JSONObject> records(Context c,String prefix){
        ArrayList<JSONObject> all=new ArrayList<>();
        for(Map.Entry<String,?> e:db(c).getAll().entrySet())if(e.getKey().startsWith(prefix))try{
            all.add(new JSONObject((String)e.getValue()));
        }catch(Exception ignored){}
        all.sort((x,y)->Long.compare(y.optLong("created"),x.optLong("created")));
        return all;
    }
    static JSONArray rules(Context c){return new JSONArray(records(c,"r:"));}
    static String title(Context c,String id){
        try{return new JSONObject(db(c).getString("j:"+id,"")).getString("name");}catch(Exception e){return "File";}
    }
    static String snapshot(Context c){
        long ver=snapshotVersion;
        boolean active=working||pending.get();
        boolean onWifi=wifi(c);
        String hit=cachedSnapshot;
        if(hit!=null&&cachedVersion==ver&&cachedActive==active&&cachedWifi==onWifi)return hit;
        try{
            JSONArray list=new JSONArray();
            for(JSONObject j:records(c,"j:")){
                j.remove("uri");j.remove("marker");j.remove("grant");j.remove("fromGrant");j.remove("stamp");j.remove("etag");
                if(working&&j.optString("id").equals(activeId)&&activeOffset>j.optLong("offset"))
                    j.put("offset",activeOffset);
                if(!active&&("Running".equals(j.optString("state"))||"Queued".equals(j.optString("state")))){
                    j.put("state",j.optBoolean("wifi")&&!onWifi?"Waiting for Wi-Fi":"Paused");
                }
                list.put(j);
            }
            JSONArray rules=rules(c);
            for(int i=0;i<rules.length();i++){rules.getJSONObject(i).remove("uri");rules.getJSONObject(i).remove("grant");}
            File dir=c.getFilesDir();
            String res=new JSONObject().put("jobs",list).put("rules",rules)
                .put("free",dir.getUsableSpace()).put("total",dir.getTotalSpace()).toString();
            cachedVersion=ver;cachedActive=active;cachedWifi=onWifi;cachedSnapshot=res;
            return res;
        }catch(Exception e){return "{\"jobs\":[],\"rules\":[]}";}
    }
    static synchronized void command(Context c,String id,String op)throws Exception{
        if(!id.matches("[a-f0-9-]{36}"))return;
        SharedPreferences prefs=db(c);
        if("disable".equals(op)){
            prefs.edit().remove("r:"+id).apply();
            for(JSONObject j:records(c,"j:"))if(id.equals(j.optString("rule"))&&!"Done".equals(j.optString("state")))
                command(c,j.getString("id"),"remove");
            SharedPreferences.Editor ed=prefs.edit();
            for(String k:prefs.getAll().keySet())if(k.startsWith("seen:"+id+":"))ed.remove(k);
            ed.apply();bump();
            SyncJob.schedule(c);return;
        }
        JSONObject j=new JSONObject(prefs.getString("j:"+id,""));
        if("remove".equals(op)){
            prefs.edit().remove("j:"+id).remove("paused:"+id).apply();bump();
            worker.execute(()->{
                source(c,j).delete();temp(c,j).delete();
            });
            return;
        }
        if("Done".equals(j.optString("state")))return;
        boolean pause="pause".equals(op);
        prefs.edit().putBoolean("paused:"+id,pause).apply();
        j.put("state",pause?"Paused":"Queued").remove("error");
        add(c,j);
        if(!pause)TransferService.kick(c);
    }
    static void interrupt(){interrupted=true;}
    private static void check(Context c,JSONObject j)throws InterruptedIOException{
        String id=j.optString("id");
        if(j.optBoolean("wifi")&&!wifi(c))throw new InterruptedIOException();
        if(interrupted||!db(c).contains("j:"+id)||db(c).getBoolean("paused:"+id,false))throw new InterruptedIOException();
    }
    private static synchronized void save(Context c,JSONObject j)throws Exception{
        check(c,j);add(c,j);
    }
    static void run(Context c,boolean periodic,Runnable done){
        if(!pending.compareAndSet(false,true)){
            worker.execute(done);return;
        }
        worker.execute(()->{
            working=true; pending.set(false); interrupted=false;
            try{
                Context app=c.getApplicationContext();
                ConnectivityManager network=app.getSystemService(ConnectivityManager.class);
                Network n=network.getActiveNetwork();
                MainActivity.publishNetwork(n==null?null:network.getLinkProperties(n));
                String[] local=MainActivity.startClient(app.getNoBackupFilesDir().getAbsolutePath()).split(" ");
                if(local.length!=2)return;
                origin=local[0];cookie="lc_android="+local[1];
                for(int i=0;i<25&&!interrupted;i++){
                    try{if("ready".equals(json(null,"/native/status",null).optString("phase")))break;}
                    catch(Exception ignored){}
                    Thread.sleep(800);
                }
                if(periodic||db(c).getBoolean("scan",false)){
                    db(c).edit().remove("scan").apply();
                    for(JSONObject rule:records(c,"r:"))scan(c,rule);
                }
                ArrayList<JSONObject> jobs=records(c,"j:");
                Collections.reverse(jobs);
                for(JSONObject j:jobs){
                    if(interrupted)break;
                    String state=j.optString("state");
                    if("Done".equals(state)||"Paused".equals(state)||("Failed".equals(state)&&(!periodic||!j.has("rule"))))continue;
                    if(j.optBoolean("wifi")&&!wifi(c))continue;
                    try{
                        current=j;check(c,j);
                        j.put("state","Running").remove("error");save(c,j);
                        if(c instanceof TransferService)c.getSystemService(NotificationManager.class).notify(18,
                            ((TransferService)c).notification(j.getString("kind")+" · "+j.getString("name")));
                        if(j.has("uri")||j.has("local")||j.has("from"))upload(c,j);
                        else download(c,j);
                        j.put("state","Done").put("finished",System.currentTimeMillis());
                        save(c,j);
                        if(j.has("stamp"))db(c).edit().putString(j.getString("marker"),j.getString("stamp")).apply();
                        source(c,j).delete();
                    }catch(Exception e){
                        try{
                            check(c,j);
                            String msg=e instanceof Problem?e.getMessage():"Check the connection, file access and free space, then retry.";
                            j.put("state","Failed").put("error",msg);save(c,j);
                        }catch(Exception ignored){}
                    }
                }
                int kept=0;
                SharedPreferences.Editor prune=null;
                for(JSONObject j:records(c,"j:"))if("Done".equals(j.optString("state"))&&++kept>150){
                    if(prune==null)prune=db(c).edit();
                    prune.remove("j:"+j.optString("id"));
                }
                if(prune!=null){prune.apply();bump();}
            }catch(Exception ignored){}finally{current=null;activeId=null;activeOffset=0;working=false;bump();done.run();}
        });
    }
    static class Problem extends IOException{Problem(String msg){super(msg);}}
    private static HttpURLConnection request(String target,String path)throws Exception{
        HttpURLConnection h=(HttpURLConnection)new URL(origin+path).openConnection(java.net.Proxy.NO_PROXY);
        h.setConnectTimeout(15000);h.setReadTimeout(90000);h.setInstanceFollowRedirects(false);
        h.setRequestProperty("Cookie",cookie);h.setRequestProperty("Origin",origin);
        if(target!=null){
            if(current!=null){
                String grant=current.optString(target.equals(current.optString("from"))?"fromGrant":"grant");
                if(!grant.isEmpty())h.setRequestProperty("X-LC-Pair",grant);
            }
            h.setRequestProperty("X-LC-Peer",target);h.setRequestProperty("X-LC-Target",target);
        }
        return h;
    }
    private static JSONObject reply(HttpURLConnection h)throws Exception{
        int code=h.getResponseCode();
        InputStream in=code==200?h.getInputStream():h.getErrorStream();
        if(in==null)throw new Problem("Laptop unavailable. Retry when connected.");
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        try(InputStream stream=in){
            byte[] buf=new byte[4096];
            for(int n;(n=stream.read(buf))>=0&&out.size()<262144;)out.write(buf,0,n);
        }
        JSONObject obj=new JSONObject(out.toString("UTF-8"));
        if(code!=200)throw new Problem(obj.optString("error","Try again."));
        return obj;
    }
    static JSONObject json(String target,String path,JSONObject data)throws Exception{
        HttpURLConnection h=request(target,path);
        boolean ok=false;
        try{
            if(data!=null){
                h.setDoOutput(true);h.setRequestProperty("Content-Type","application/json");
                try(OutputStream out=h.getOutputStream()){out.write(data.toString().getBytes("UTF-8"));}
            }
            JSONObject res=reply(h);
            ok=true;
            return res;
        }finally{if(!ok)h.disconnect();}
    }
    static void copy(Context c,JSONObject j,InputStream in,OutputStream out)throws Exception{
        byte[] buf=new byte[262144];
        for(int n;(n=in.read(buf))>=0;){check(c,j);out.write(buf,0,n);}
    }
    static InputStream read(Context c,JSONObject j)throws Exception{
        if(j.optBoolean("local"))return new FileInputStream(source(c,j));
        InputStream in=c.getContentResolver().openInputStream(Uri.parse(j.getString("uri")));
        if(in==null)throw new Problem("Choose this file again.");
        return in;
    }
    static void upload(Context c,JSONObject j)throws Exception{
        if(j.has("uri")&&!j.optBoolean("local")){
            try(Cursor rows=c.getContentResolver().query(Uri.parse(j.getString("uri")),
                new String[]{Document.COLUMN_LAST_MODIFIED,Document.COLUMN_SIZE},null,null,null)){
                if(rows!=null&&rows.moveToFirst()){
                    String version=rows.getLong(0)+"-"+rows.getLong(1);
                    if(j.has("version")&&!version.equals(j.optString("version")))throw new Problem("File changed. Remove this task and select the file again.");
                    j.put("version",version);
                }
            }catch(Problem e){throw e;}catch(Exception ignored){}
        }
        if(j.optBoolean("stage")){
            try(InputStream in=read(c,j);OutputStream out=new FileOutputStream(source(c,j))){copy(c,j,in,out);}
            j.put("local",true).put("stage",false).put("size",source(c,j).length());save(c,j);
        }
        save(c,j);
        if(j.has("sub")){
            String folder=j.getString("base");
            for(String child:j.getString("sub").split("/")){
                if(child.isEmpty())continue;
                HttpURLConnection h=request(j.getString("target"),"/api/mkdir?path="+Uri.encode(folder));
                boolean ok=false;
                try{
                    h.setDoOutput(true);h.setRequestProperty("Content-Type","application/json");
                    try(OutputStream out=h.getOutputStream()){out.write(new JSONObject().put("name",child).toString().getBytes("UTF-8"));}
                    int code=h.getResponseCode();
                    if(code==409){
                        InputStream err=h.getErrorStream();
                        if(err!=null)try(InputStream s=err){byte[] drain=new byte[1024];while(s.read(drain)>=0){}}
                        ok=true;
                    }else{
                        reply(h);
                        ok=true;
                    }
                }finally{if(!ok)h.disconnect();}
                folder+="/"+child;
            }
        }
        if(j.has("from")&&j.optLong("size")<0){
            HttpURLConnection h=request(j.getString("from"),"/api/download?path="+Uri.encode(j.getString("src")));
            boolean ok=false;
            try{
                h.setRequestMethod("HEAD");
                if(h.getResponseCode()!=200||h.getContentLengthLong()<0||h.getHeaderField("ETag")==null)throw new Problem("Update and reconnect the source laptop.");
                j.put("size",h.getContentLengthLong()).put("etag",h.getHeaderField("ETag"));save(c,j);
                ok=true;
            }finally{if(!ok)h.disconnect();}
        }
        long total=j.getLong("size"),pos=j.optLong("offset");
        String url="/api/part?path="+Uri.encode(j.getString("path"))+"&name="+Uri.encode(j.getString("name"))
            +"&size="+total+"&id="+j.getString("id")+(j.has("rule")?("Camera backup".equals(j.optString("kind"))?"&sync=1":"&sync=folder"):"");
        byte[] buffer=new byte[(int)Math.min(total,CHUNK)];
        InputStream local=null;
        try{
            for(;;){
                check(c,j);
                int length=(int)Math.min(total-pos,CHUNK);
                if(j.has("from")){
                    if(length>0)try(InputStream in=range(j.getString("from"),j.getString("src"),pos,pos+length-1,j)){
                        new DataInputStream(in).readFully(buffer,0,length);
                    }
                }else{
                    if(local==null){
                        local=read(c,j);
                        for(long left=pos;left>0;){
                            check(c,j);
                            long n=local.skip(left);
                            if(n==0){if(local.read()<0)throw new EOFException();n=1;}
                            left-=n;
                        }
                    }
                    new DataInputStream(local).readFully(buffer,0,length);
                    if(pos+length==total&&local.read()!=-1)throw new Problem("File changed. Select it again.");
                }
                check(c,j);
                HttpURLConnection h=request(j.getString("target"),url+"&offset="+pos);
                JSONObject result;
                boolean ok=false;
                try{
                    h.setDoOutput(true);h.setFixedLengthStreamingMode(length);h.setRequestProperty("Content-Type","application/octet-stream");
                    try(OutputStream out=h.getOutputStream()){out.write(buffer,0,length);}
                    result=reply(h);
                    ok=true;
                }finally{if(!ok)h.disconnect();}
                if(result.has("name")){
                    j.put("name",result.getString("name")).put("offset",total).put("file",result.getString("path"))
                        .put("duplicate",result.optBoolean("duplicate"));return;
                }
                long next=result.getLong("offset");
                if(next<0||next>total||next==pos)throw new IOException();
                if(next!=pos+length&&local!=null){local.close();local=null;}
                pos=next;j.put("offset",pos);save(c,j);
            }
        }finally{if(local!=null)local.close();}
    }
    static InputStream range(String target,String path,long start,long end,JSONObject j)throws Exception{
        HttpURLConnection h=request(target,"/api/download?path="+Uri.encode(path));
        h.setRequestProperty("If-Match",j.getString("etag"));
        h.setRequestProperty("Range","bytes="+start+"-"+end);
        if(h.getResponseCode()!=206||!j.getString("etag").equals(h.getHeaderField("ETag"))||
            !("bytes "+start+"-"+end+"/"+j.getLong("size")).equals(h.getHeaderField("Content-Range"))){
            int code=h.getResponseCode();h.disconnect();
            throw new Problem(code==412?"File changed. Remove and download again.":"Reconnect to the laptop and retry.");
        }
        return new FilterInputStream(h.getInputStream()){
            private boolean eof;
            @Override public int read()throws IOException{int r=super.read();if(r<0)eof=true;return r;}
            @Override public int read(byte[] b,int off,int len)throws IOException{int r=super.read(b,off,len);if(r<0)eof=true;return r;}
            @Override public void close()throws IOException{try{super.close();}finally{if(!eof)h.disconnect();}}
        };
    }
    static String mimeType(String name){
        int dot=name.lastIndexOf('.');
        if(dot<=0||dot==name.length()-1)return "application/octet-stream";
        String t=MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot+1).toLowerCase(Locale.ROOT));
        return t==null?"application/octet-stream":t;
    }
    static void download(Context c,JSONObject j)throws Exception{
        String target=j.getString("target"),path=j.getString("path");
        File tmp=temp(c,j);
        if(!j.has("etag")){
            HttpURLConnection h=request(target,"/api/download?path="+Uri.encode(path));
            boolean ok=false;
            try{
                h.setRequestMethod("HEAD");
                if(h.getResponseCode()!=200||h.getHeaderField("ETag")==null||h.getContentLengthLong()<0)
                    throw new Problem("Update or reconnect your laptop.");
                j.put("size",h.getContentLengthLong()).put("etag",h.getHeaderField("ETag"));save(c,j);
                ok=true;
            }finally{if(!ok)h.disconnect();}
        }
        long total=j.getLong("size");
        try(RandomAccessFile out=new RandomAccessFile(tmp,"rw")){
            long pos=Math.min(out.length(),j.optLong("offset"));
            out.setLength(pos);out.seek(pos);
            byte[] buf=new byte[262144];
            int chunksSinceSync=0;
            while(pos<total){
                check(c,j);
                long end=Math.min(total,pos+CHUNK)-1;
                try(InputStream in=range(target,path,pos,end,j)){
                    for(int n;(n=in.read(buf))>=0;){check(c,j);out.write(buf,0,n);pos+=n;}
                }
                if(pos!=end+1)throw new EOFException();
                activeId=j.optString("id");activeOffset=pos;
                if(++chunksSinceSync>=4||pos==total){
                    out.getChannel().force(false);
                    chunksSinceSync=0;
                    j.put("offset",pos);save(c,j);
                }else bump();
            }
        }
        check(c,j);
        ContentResolver resolver=c.getContentResolver();
        ContentValues values=new ContentValues();
        values.put("_display_name",j.getString("name"));values.put("mime_type",mimeType(j.getString("name")));values.put("is_pending",1);
        Uri dest=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
        if(dest==null)throw new IOException();
        try(InputStream in=new FileInputStream(tmp);OutputStream out=resolver.openOutputStream(dest)){
            copy(c,j,in,out);
        }catch(Exception e){resolver.delete(dest,null,null);throw e;}
        values.clear();values.put("is_pending",0);
        resolver.update(dest,values,null,null);tmp.delete();
    }
    static boolean wifi(Context c){
        ConnectivityManager cm=c.getSystemService(ConnectivityManager.class);
        NetworkCapabilities cap=cm.getNetworkCapabilities(cm.getActiveNetwork());
        return cap!=null&&cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
    }
    static void scan(Context c,JSONObject rule){
        String id=rule.optString("id");
        try{
            if(rule.optBoolean("wifi")&&!wifi(c)){
                rule.put("summary","Waiting for Wi-Fi");
            }else{
                Set<String> active=new HashSet<>();
                for(JSONObject j:records(c,"j:"))if(j.has("marker")&&!"Done".equals(j.optString("state")))active.add(j.optString("marker"));
                Uri tree=Uri.parse(rule.getString("uri"));
                int[] counts={0,0};
                walk(c,rule,tree,DocumentsContract.getTreeDocumentId(tree),"",active,counts,new HashSet<>());
                rule.put("summary",counts[0]+" queued · "+counts[1]+" up to date");
            }
        }catch(Exception e){try{rule.put("summary","Scan interrupted. Check folder access and retry.");}catch(Exception ignored){}}
        synchronized(Tasks.class){
            if(db(c).contains("r:"+id)){db(c).edit().putString("r:"+id,rule.toString()).apply();bump();}
        }
    }
    static void walk(Context c,JSONObject rule,Uri tree,String parent,String sub,Set<String> active,int[] count,Set<String> visited)throws Exception{
        String id=rule.getString("id");
        if(!visited.add(parent)||count[0]>=250||sub.length()>1024)return;
        Uri children=DocumentsContract.buildChildDocumentsUriUsingTree(tree,parent);
        String[] cols={Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME,Document.COLUMN_MIME_TYPE,Document.COLUMN_SIZE,Document.COLUMN_LAST_MODIFIED};
        try(Cursor rows=c.getContentResolver().query(children,cols,null,null,null)){
            if(rows==null)throw new IOException();
            while(rows.moveToNext()&&count[0]<250){
                if(interrupted||!db(c).contains("r:"+id))return;
                String child=rows.getString(0),raw=rows.getString(1),mime=rows.getString(2);
                if(raw==null||raw.startsWith("."))continue;
                String name=Incoming.sanitizeName(raw);
                if(Document.MIME_TYPE_DIR.equals(mime)){
                    walk(c,rule,tree,child,sub+"/"+name,active,count,visited);
                    continue;
                }
                if(rule.optBoolean("photos")&&(mime==null||!(mime.startsWith("image/")||mime.startsWith("video/"))))continue;
                long size=rows.isNull(3)?-1:rows.getLong(3);
                String marker="seen:"+id+":"+child;
                String stamp=sub+"/"+name+"@"+size+"@"+rows.getLong(4);
                if(stamp.equals(db(c).getString(marker,""))){count[1]++;continue;}
                if(!active.add(marker))continue;
                JSONObject j=task(rule.getString("kind"),rule.getString("target"),rule.getString("path")+sub,name)
                    .put("uri",DocumentsContract.buildDocumentUriUsingTree(tree,child).toString()).put("rule",id)
                    .put("size",size).put("stage",size<0).put("marker",marker).put("stamp",stamp)
                    .put("grant",rule.optString("grant")).put("base",rule.getString("path")).put("sub",sub).put("wifi",rule.optBoolean("wifi"));
                synchronized(Tasks.class){
                    if(!db(c).contains("r:"+id))return;
                    add(c,j);
                }
                count[0]++;
            }
        }
    }
}
