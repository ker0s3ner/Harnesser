package dev.harnesser.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.regex.Pattern;

/** Harnesser Web in a window of its own: pair once with the link from the computer, then it opens to your chats. */
public class MainActivity extends Activity {
    private static final Pattern TOKEN = Pattern.compile("t=[0-9a-f]{64}");
    private SharedPreferences prefs;
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("pairing", MODE_PRIVATE);
        String link = prefs.getString("link", "");
        if (link.isEmpty()) pairing(""); else connect(link);
        offer(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        offer(intent);
    }

    /** A harnesser://pair link from the phone's browser. Any page can send one, so it is asked about first. */
    private void offer(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"harnesser".equals(data.getScheme())) return;
        final String link = data.getQueryParameter("link");
        intent.setData(null);
        if (!valid(link)) return;
        new AlertDialog.Builder(this)
            .setTitle("Connect to " + Uri.parse(link).getAuthority() + "?")
            .setMessage("Only do this if you just scanned the code on your own computer.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Connect", (dialog, which) -> pair(link))
            .show();
    }

    private static boolean valid(String link) {
        if (link == null) return false;
        Uri uri = Uri.parse(link);
        return ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) && uri.getHost() != null
            && uri.getFragment() != null && TOKEN.matcher(uri.getFragment()).matches();
    }

    private void pair(String link) {
        prefs.edit().putString("link", link).apply();
        connect(link);
    }

    private void forget() {
        prefs.edit().clear().apply();
        WebStorage.getInstance().deleteAllData();
        pairing("");
    }

    private void pairing(String problem) {
        if (web != null) { web.destroy(); web = null; }
        int gap = (int) (20 * getResources().getDisplayMetrics().density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(gap, gap, gap, gap);
        TextView help = new TextView(this);
        help.setText("On your computer, open Harnesser → Settings → Phone & web. Scan the code with your camera, or paste the link here.");
        help.setTextSize(16);
        EditText input = new EditText(this);
        input.setHint("http://…:4280/#t=…");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setSingleLine(true);
        TextView error = new TextView(this);
        error.setText(problem);
        Button go = new Button(this);
        go.setText("Connect");
        go.setOnClickListener(v -> {
            String link = input.getText().toString().trim();
            if (valid(link)) pair(link); else error.setText("That isn't a pairing link.");
        });
        box.addView(help);
        box.addView(input);
        box.addView(go);
        box.addView(error);
        setContentView(box);
    }

    private void connect(String link) {
        if (web != null) web.destroy();
        final Uri home = Uri.parse(link);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " HarnesserAndroid");
        CookieManager.getInstance().setAcceptCookie(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri to = request.getUrl();
                if ("harnesser".equals(to.getScheme())) {
                    if ("forget".equals(to.getHost())) forget();
                    return true;
                }
                if (home.getScheme().equals(to.getScheme()) && home.getAuthority().equals(to.getAuthority())) return false;
                // everything else belongs in the browser, never in the view that holds the pairing
                if ("http".equals(to.getScheme()) || "https".equals(to.getScheme())) open(to);
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) view.post(() -> unreachable(link));
            }
        });
        // links in replies ask for a new window; with none offered they arrive above and go to the browser
        setContentView(web);
        web.loadUrl(link);
    }

    private void unreachable(String link) {
        new AlertDialog.Builder(this)
            .setTitle("Can't reach your computer")
            .setMessage("Is it awake with Harnesser open? If you use Tailscale, is it connected on both?")
            .setPositiveButton("Try again", (dialog, which) -> connect(link))
            .setNegativeButton("Pair again", (dialog, which) -> forget())
            .setCancelable(false)
            .show();
    }

    private void open(Uri uri) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
        catch (ActivityNotFoundException ignored) { }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
