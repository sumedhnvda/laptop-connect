package app.laptopconnect;
import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.*;
import java.util.Locale;

// Only completed private downloads can be opened with a temporary read grant.
public final class LocalFiles extends ContentProvider {
    public boolean onCreate(){return true;}
    private File lookup(Uri uri){
        String id=uri.getLastPathSegment();
        if(id==null||!id.matches("[a-f0-9-]{36}"))throw new IllegalArgumentException();
        return new File(getContext().getFilesDir(),id+".offline");
    }
    static String type(String name){
        String ext=name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
        String t=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return t==null?"application/octet-stream":t;
    }
    public String getType(Uri u){return type(Tasks.title(getContext(),u.getLastPathSegment()));}
    public Cursor query(Uri u,String[] projection,String s,String[] a,String order){
        File file=lookup(u);
        MatrixCursor c=new MatrixCursor(projection!=null?projection:new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE});
        MatrixCursor.RowBuilder row=c.newRow();
        for(String key:c.getColumnNames())row.add(OpenableColumns.SIZE.equals(key)?file.length():
            OpenableColumns.DISPLAY_NAME.equals(key)?Tasks.title(getContext(),u.getLastPathSegment()):null);
        return c;
    }
    public ParcelFileDescriptor openFile(Uri u,String mode)throws FileNotFoundException{
        if(!"r".equals(mode))throw new FileNotFoundException();
        return ParcelFileDescriptor.open(lookup(u),ParcelFileDescriptor.MODE_READ_ONLY);
    }
    public Uri insert(Uri u,ContentValues v){throw new UnsupportedOperationException();}
    public int update(Uri u,ContentValues v,String s,String[] a){throw new UnsupportedOperationException();}
    public int delete(Uri u,String s,String[] a){throw new UnsupportedOperationException();}
}
