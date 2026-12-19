package app.laptopconnect;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import java.io.*;
import org.json.*;

final class TransferBridge {
    static final int TREE=83;
    private final Activity a;
    TransferBridge(Activity activity){a=activity;SyncJob.schedule(a);}
    static String selectedLaptop(Context c){return Tasks.db(c).getString("selected","");}
    @JavascriptInterface public void select(String laptop,String grant){
        Tasks.db(a).edit().putString("selected",laptop).putString("grant:"+laptop,grant).apply();
    }
    @JavascriptInterface public String status(){return Tasks.snapshot(a);}
    @JavascriptInterface public void notifications(){
        a.runOnUiThread(()->{
            try{
                a.startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,a.getPackageName()));
            }catch(ActivityNotFoundException e){Toast.makeText(a,"Open Foldway notifications in Android settings.",Toast.LENGTH_SHORT).show();}
        });
    }
    @JavascriptInterface public String command(String id,String op){
        try{
            if("open".equals(op)){
                Uri u=Uri.parse("content://"+a.getPackageName()+".offline/"+id);
                a.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(u,LocalFiles.type(Tasks.title(a,id)))
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            } else if("scan".equals(op)){
                Tasks.db(a).edit().putBoolean("scan",true).apply();
                TransferService.kick(a);
            } else Tasks.command(a,id,op);
            return "";
        }catch(Exception e){return "open".equals(op)?"Install a viewer for this file type.":"Try again with the app open.";}
    }
    static void enqueueDownload(Context c,String target,String path,String name,boolean offline){
        try {
            Tasks.add(c,Tasks.task(offline||Build.VERSION.SDK_INT<29?"Offline":"Download",target,path,Incoming.sanitizeName(name)));
            TransferService.kick(c);
            Toast.makeText(c,offline||Build.VERSION.SDK_INT<29?"Saving to Offline files":"Download queued",Toast.LENGTH_SHORT).show();
        }catch(Exception e){Toast.makeText(c,"Could not start download",Toast.LENGTH_SHORT).show();}
    }
    @JavascriptInterface public void download(String target,String path,String name,boolean offline){
        a.runOnUiThread(()->enqueueDownload(a,target,path,name,offline));
    }
    @JavascriptInterface public boolean copy(String from,String path,String name,String target,String folder,String grant){
        try{
            Tasks.add(a,Tasks.task("Send",target,folder,Incoming.sanitizeName(name)).put("from",from).put("src",path).put("grant",grant).put("fromGrant",Tasks.db(a).getString("grant:"+from,"")));
            TransferService.kick(a);return true;
        }catch(Exception e){return false;}
    }
    @JavascriptInterface public void chooseTree(String target,String folder,boolean photos,boolean wifi){
        a.runOnUiThread(()->{
            try{
                JSONObject rule=Tasks.task(photos?"Camera backup":"Folder sync",target,folder,"")
                    .put("wifi",wifi).put("photos",photos).put("grant",Tasks.db(a).getString("grant:"+target,""));
                Tasks.db(a).edit().putString("pending",rule.toString()).apply();
                a.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION),TREE);
            }catch(Exception e){Toast.makeText(a,"Folder picker unavailable",Toast.LENGTH_LONG).show();}
        });
    }
    static void selected(Context c,Uri uri){
        try{
            JSONObject rule=new JSONObject(Tasks.db(c).getString("pending",""));
            c.getContentResolver().takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);
            String tree=DocumentsContract.getTreeDocumentId(uri);
            rule.put("uri",uri.toString()).put("name",tree.substring(tree.lastIndexOf('/')+1));
            Tasks.db(c).edit().remove("pending").putString("r:"+rule.getString("id"),rule.toString())
                .putBoolean("scan",true).apply();
            SyncJob.schedule(c);
            TransferService.kick(c);
        }catch(Exception e){Toast.makeText(c,"Select a readable folder",Toast.LENGTH_LONG).show();}
    }
}
