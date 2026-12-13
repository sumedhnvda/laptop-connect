package app.laptopconnect;

import android.app.*;
import android.content.*;
import android.os.*;

// A user-initiated queue may outlive the WebView and its Activity.
public final class TransferService extends Service {
    private static final String CHANNEL="transfers";
    static void kick(Context c){
        c.startForegroundService(new Intent(c,TransferService.class));
    }
    Notification notification(String msg){
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this,CHANNEL).setContentTitle("Laptop Connect")
            .setContentText(msg).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).build();
    }
    public int onStartCommand(Intent intent,int flags,int startId){
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL,"File transfers",NotificationManager.IMPORTANCE_LOW));
        startForeground(18,notification("Checking transfers…"));
        Tasks.run(this,false,()->stopSelf(startId));
        return START_NOT_STICKY;
    }
    @Override public void onTimeout(int startId,int type){Tasks.interrupt();stopSelf();}
    public IBinder onBind(Intent i){return null;}
}
