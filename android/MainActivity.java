package app.laptopconnect;

import android.app.Activity;
import android.content.Intent;
import android.net.*;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import android.widget.FrameLayout;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.NetworkInterface;
import java.net.URL;
import org.json.*;

public final class MainActivity extends Activity {
    static { System.loadLibrary("connect"); }
    static native String startClient(String dir);
    private static native void updateNetwork(String interfaces);
    private WebView web;
    private Incoming incoming;
    private String origin, cookie, download;
    private ConnectivityManager manager;
    private View video;
    private WebChromeClient.CustomViewCallback callback;
    private final ConnectivityManager.NetworkCallback changes = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network n) { refreshNetwork(); notifyResume(); }
        @Override public void onLinkPropertiesChanged(Network n, LinkProperties p) { publishNetwork(p); notifyResume(); }
        @Override public void onLost(Network n) { refreshNetwork(); }
    };

    private void notifyResume() {
        runOnUiThread(() -> {
            if (web != null && !isDestroyed()) {
                web.evaluateJavascript("window.dispatchEvent(new Event('lc-resume'))", null);
            }
        });
    }

    private void refreshNetwork() {
        Network n = manager.getActiveNetwork();
        publishNetwork(n == null ? null : manager.getLinkProperties(n));
    }

    static void publishNetwork(LinkProperties link) {
        JSONArray list = new JSONArray();
        if (link != null && link.getInterfaceName() != null) {
            try {
                String name = link.getInterfaceName();
                int index = 1;
                try {
                    NetworkInterface net = NetworkInterface.getByName(name);
                    if (net != null) index = net.getIndex();
                } catch (Exception ignored) {}
                JSONArray ips = new JSONArray();
                for (LinkAddress a : link.getLinkAddresses()) {
                    ips.put(a.getAddress().getHostAddress().split("%")[0] + "/" + a.getPrefixLength());
                }
                list.put(new JSONObject().put("Name", name).put("Index", index)
                    .put("Mtu", 1500).put("Addresses", ips));
            } catch (JSONException ignored) {}
        }
        updateNetwork(list.toString());
    }

    private void message(String s) {
        runOnUiThread(() -> Toast.makeText(this, s, Toast.LENGTH_LONG).show());
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        manager = getSystemService(ConnectivityManager.class);
        refreshNetwork();
        manager.registerDefaultNetworkCallback(changes);
        String[] result = startClient(getNoBackupFilesDir().getAbsolutePath()).split(" ");
        if (result.length != 2) {
            message("Couldn't open Foldway. Close the app and try again.");
            finish();
            return;
        }
        origin = result[0];
        cookie = "lc_android=" + result[1];
        web = new WebView(this);
        incoming = new Incoming(this, web);
        web.addJavascriptInterface(incoming, "LaptopTransfers");
        web.addJavascriptInterface(new TransferBridge(this), "LibraryTasks");
        incoming.receive(getIntent());
        FrameLayout container = new FrameLayout(this);
        container.setBackgroundColor(0xfff6f8f6);
        container.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(container);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        container.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " LaptopConnectAndroid/1");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest r) {
                Uri uri = r.getUrl();
                if (uri.toString().startsWith(origin + "/")) return false;
                if (r.isForMainFrame() && r.hasGesture() && "https".equals(uri.getScheme())
                        && "login.tailscale.com".equals(uri.getAuthority())) {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    Bundle options = new Bundle();
                    options.putBinder("android.support.customtabs.extra.SESSION", null);
                    intent.putExtras(options);
                    try { startActivity(intent); }
                    catch (android.content.ActivityNotFoundException e) { message("Install a browser to sign in."); }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback cb) {
                if (video != null) { cb.onCustomViewHidden(); return; }
                video = view;
                callback = cb;
                addContentView(view, new ViewGroup.LayoutParams(-1, -1));
            }
            @Override public void onHideCustomView() { hideVideo(); }
        });
        web.setDownloadListener((url, agent, header, type, size) -> {
            if (!url.startsWith(origin + "/api/download?") || download != null) return;
            download = url;
            String selected = TransferBridge.selectedLaptop(this);
            String remotePath = Uri.parse(url).getQueryParameter("path");
            if (selected != null && !selected.isEmpty() && remotePath != null && !remotePath.isEmpty()) {
                TransferBridge.enqueueDownload(this, selected, remotePath, remotePath.replaceFirst("^.*/", ""));
                download = null;
                return;
            }
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(type == null ? "application/octet-stream" : type)
                .putExtra(Intent.EXTRA_TITLE, URLUtil.guessFileName(url, header, type));
            try { startActivityForResult(save, 1); }
            catch (android.content.ActivityNotFoundException e) { download = null; message("No file picker available."); }
        });
        CookieManager.getInstance().setCookie(origin + "/", cookie + "; HttpOnly; Path=/; SameSite=Strict",
            ok -> { if (!isDestroyed()) web.loadUrl(origin + "/"); });
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (incoming != null) incoming.receive(intent);
    }

    @Override protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if(request==TransferBridge.TREE){
            if(status==RESULT_OK && data!=null && data.getData()!=null)
                TransferBridge.selected(this,data.getData());
            return;
        }
        if (request == Incoming.PICK) {
            if (status == RESULT_OK && data != null) incoming.receive(data);
            return;
        }
        final String source = download;
        download = null;
        if (request != 1 || status != RESULT_OK || source == null || data == null || data.getData() == null) return;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection)new URL(source).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("Cookie", cookie);
                if (conn.getResponseCode() != 200) throw new IOException();
                try (InputStream in = conn.getInputStream();
                     OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out == null) throw new IOException();
                    byte[] bytes = new byte[65536];
                    for (int n; (n = in.read(bytes)) >= 0;) out.write(bytes, 0, n);
                }
                message("File saved");
            } catch (Exception e) { message("Download interrupted. Check the laptop and try again."); }
            finally { if (conn != null) conn.disconnect(); }
        }).start();
    }
    private void hideVideo() {
        if (video == null) return;
        ((ViewGroup)video.getParent()).removeView(video);
        video = null;
        callback.onCustomViewHidden();
    }
    @Override protected void onResume() {
        super.onResume();
        if (manager != null) refreshNetwork();
        if (web != null) {
            web.onResume();
            web.resumeTimers();
            notifyResume();
        }
    }
    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            if (manager != null) refreshNetwork();
            notifyResume();
        }
    }
    @Override public void onBackPressed() {
        if (video != null) hideVideo();
        else if (web != null) {
            // Let the topmost sheet handle Back before navigating out of a folder.
            web.evaluateJavascript("(()=>{const dialogs=document.querySelectorAll('dialog[open]');"
                +"const d=dialogs[dialogs.length-1];if(!d)return false;"
                +"if(d.dispatchEvent(new Event('cancel',{cancelable:true})))d.close();return true})()", handled -> {
                    if (isDestroyed() || "true".equals(handled)) return;
                    if (web.canGoBack()) web.goBack();
                    else MainActivity.super.onBackPressed();
                });
        } else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        manager.unregisterNetworkCallback(changes);
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
