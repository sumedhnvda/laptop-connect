package app.laptopconnect;
import android.app.job.*;
import android.content.*;
public final class SyncJob extends JobService {
    static void schedule(Context c){
        JobScheduler scheduler=c.getSystemService(JobScheduler.class);
        if(Tasks.rules(c).length()==0){scheduler.cancel(41);return;}
        scheduler.schedule(new JobInfo.Builder(41,new ComponentName(c,SyncJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(30*60*1000L)
            .setPersisted(true).setRequiresStorageNotLow(true).build());
    }
    public boolean onStartJob(JobParameters p){
        Tasks.run(this,true,()->jobFinished(p,false));
        return true;
    }
    public boolean onStopJob(JobParameters p){Tasks.interrupt();return true;}
}
