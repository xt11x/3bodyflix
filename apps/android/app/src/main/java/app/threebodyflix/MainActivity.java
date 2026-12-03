package app.threebodyflix;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.InputStream;

// 3BodyFlix for Android: the site's own files are inside the app (assets/site), served from inside the app under the
// website's own address (so it opens even where the website is blocked, and the account server accepts it).
// Addons and streams still come from the internet.
public class MainActivity extends Activity {
    static final String HOST = "xt11x.github.io", ROOT = "/3bodyflix";
    WebView web;
    FrameLayout root;
    View fullView;
    WebChromeClient.CustomViewCallback fullDone;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0a0a10"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " 3BodyFlixApp"); // the site knows it is inside the app
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (!ours(u)) return "GET".equals(r.getMethod()) && MEDIA.matcher(String.valueOf(u.getPath())).find() ? media(r) : null;
                String p = u.getPath().substring(ROOT.length());
                if (p.isEmpty() || p.equals("/") || p.contains("..")) p = "/index.html";
                try {
                    return new WebResourceResponse(mime(p), "utf-8", getAssets().open("site" + p));
                } catch (Exception notAFile) { // app pages (/movies, /music, /show/...) are all the one page; other files come from the web
                    if (p.lastIndexOf('.') > p.lastIndexOf('/')) return null;
                    try { return new WebResourceResponse("text/html", "utf-8", getAssets().open("site/index.html")); }
                    catch (Exception e) { return null; }
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if (ours(u) || host.equals("spotify.com") || host.endsWith(".spotify.com") || host.equals("tidal.com") || host.endsWith(".tidal.com")) return false; // Spotify / Tidal sign-in stays in the app
                try { // VLC / MX Player links and outside pages open in other apps
                    Intent i = "intent".equals(u.getScheme()) ? Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME) : new Intent(Intent.ACTION_VIEW, u);
                    startActivity(i);
                } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() { // the player's full-screen button
            @Override
            public void onShowCustomView(View view, CustomViewCallback done) {
                fullView = view; fullDone = done;
                root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            }

            @Override
            public void onHideCustomView() {
                if (fullView != null) root.removeView(fullView);
                fullView = null;
                if (fullDone != null) fullDone.onCustomViewHidden();
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            }
        });
        root.addView(web);
        setContentView(root);
        if (saved != null) web.restoreState(saved); else web.loadUrl("https://" + HOST + ROOT + "/");
    }

    // Live TV: playlists and video segments are fetched by the app itself (the way VLC does), so channel servers
    // that do not allow websites still play. Anything that goes wrong falls back to the WebView's own request.
    static final java.util.regex.Pattern MEDIA = java.util.regex.Pattern.compile("\\.(m3u8?|ts|m4s|aac)$", java.util.regex.Pattern.CASE_INSENSITIVE);
    static WebResourceResponse media(WebResourceRequest r) {
        try {
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(r.getUrl().toString()).openConnection();
            c.setConnectTimeout(15000); c.setReadTimeout(30000);
            for (java.util.Map.Entry<String, String> e : r.getRequestHeaders().entrySet())
                if (!"Origin".equalsIgnoreCase(e.getKey())) c.setRequestProperty(e.getKey(), e.getValue());
            int code = c.getResponseCode();
            java.io.InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            java.util.Map<String, String> h = new java.util.HashMap<>();
            h.put("Access-Control-Allow-Origin", "*");
            String type = c.getContentType() == null ? "application/octet-stream" : c.getContentType().split(";")[0].trim();
            String why = c.getResponseMessage() == null || c.getResponseMessage().isEmpty() ? "OK" : c.getResponseMessage();
            return new WebResourceResponse(type, null, code, why, h, in != null ? in : new java.io.ByteArrayInputStream(new byte[0]));
        } catch (Exception e) { return null; } // e.g. a redirect to another protocol: the WebView handles it
    }

    static boolean ours(Uri u) {
        String p = u.getPath();
        return HOST.equals(u.getHost()) && p != null && (p.equals(ROOT) || p.startsWith(ROOT + "/"));
    }

    static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        return "application/octet-stream";
    }

    @Override
    protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    public void onBackPressed() {
        if (fullView != null) { web.getWebChromeClient().onHideCustomView(); return; }
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
