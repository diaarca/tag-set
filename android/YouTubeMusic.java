package dev.diaarca.tagset;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

final class YouTubeMusic {
    private static final String HOME = "https://music.youtube.com/";
    private final FrameLayout parent;
    private final WebView controls;
    private final WebView view;
    private final Consumer<JSONObject> publish;
    private final Handler clock = new Handler(Looper.getMainLooper());
    private final String script;
    private String track;
    private String token;
    private boolean running;
    private boolean playing;
    private boolean loaded;
    private int generation;
    private int volume = 100;
    private boolean normalize;
    private Long expiresAt;
    private boolean expired;
    private final Runnable expiry = () -> {
        expiresAt = null;
        expired = true;
        pause();
        timerState();
    };
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (!running) return;
            if (loaded) {
                int request = generation;
                view.evaluateJavascript("""
                    (() => {
                      const action = window.__tagsetAndroidAction;
                      window.__tagsetAndroidAction = null;
                      return { state: window.__tagsetPlayback, action };
                    })()
                    """, result -> {
                    if (running && loaded && generation == request) playback(result);
                });
            }
            clock.postDelayed(this, 500);
        }
    };

    YouTubeMusic(TagSetActivity activity, FrameLayout parent, WebView controls,
                 Consumer<JSONObject> publish) {
        this.parent = parent;
        this.controls = controls;
        this.publish = publish;
        try (InputStream input = activity.getAssets().open("player-bridge.js")) {
            script = TagSetActivity.readText(input, 128 * 1024);
        } catch (IOException error) {
            throw new IllegalStateException("The YouTube Music bridge is missing.", error);
        }
        view = activity.webView();
        view.getSettings().setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        parent.addView(view, new FrameLayout.LayoutParams(-1, -1));
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsBeforeUnload(WebView web, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }
        });
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri url = request.getUrl();
                String host = url.getAuthority();
                return !"https".equals(url.getScheme()) || !("music.youtube.com".equals(host)
                    || "consent.youtube.com".equals(host));
            }

            @Override public void onPageStarted(WebView web, String url, android.graphics.Bitmap icon) {
                loaded = false;
            }

            @Override public void onPageFinished(WebView web, String url) {
                Uri page = Uri.parse(url);
                if (!url.startsWith(HOME) || (track != null && !track.equals(page.getQueryParameter("v")))) return;
                loaded = true;
                web.evaluateJavascript(
                    "window.__tagsetLoadToken = " + quote(token) + ";"
                    + "window.__tagsetPreferredVolume = " + volume / 100.0 + ";"
                    + "window.__tagsetNormalizeVolume = " + normalize + ";"
                    + "window.__tagsetAndroidPaused = " + !(running && playing) + ";"
                    + """
                      if (!window.__tagsetBridge) {
                        window.tagsetPlaybackHost = {
                          report(message) {
                            if (message.type === 'media-action') window.__tagsetAndroidAction = message;
                          }
                        };
                        document.addEventListener('play', ({ target }) => {
                          if (window.__tagsetAndroidPaused && target instanceof HTMLMediaElement) target.pause();
                        }, true);
                      }
                      """
                    + script, null);
                if (!playing || !running) pause();
            }

            @Override public void onReceivedError(WebView web, WebResourceRequest request, WebResourceError error) {
                if (running && request.isForMainFrame() && track != null
                    && track.equals(request.getUrl().getQueryParameter("v"))) {
                    publish.accept(TagSetActivity.json("error", "YouTube Music could not load."));
                }
            }
        });
    }

    private static String quote(String value) {
        return value == null ? "null" : JSONObject.quote(value);
    }

    void command(JSONObject command) throws JSONException, IOException {
        switch (command.getString("type")) {
            case "layout":
                layout(command);
                break;
            case "load": {
                String video = command.getString("videoId");
                String loadToken = command.getString("token");
                if (!video.matches("[A-Za-z0-9_-]{11}") || !loadToken.matches("[A-Za-z0-9-]{1,100}"))
                    throw new IOException("Invalid track.");
                if (!running) return;
                pause();
                playing = true;
                expired = false;
                track = video;
                token = loadToken;
                loaded = false;
                generation++;
                view.loadUrl(HOME + "watch?v=" + video);
                break;
            }
            case "play":
                if (!running) return;
                playing = true;
                expired = false;
                evaluate("window.__tagsetAndroidPaused=false; window.__tagsetControl?.('play').catch(() => {})");
                break;
            case "pause":
                pause();
                break;
            case "seek": {
                double position = command.getDouble("value");
                if (!Double.isFinite(position) || position < 0) throw new IOException("Invalid seek position.");
                evaluate("window.__tagsetControl?.('seek'," + position + ").catch(() => {})");
                break;
            }
            case "volume": {
                int value = command.getInt("value");
                if (value < 0 || value > 100) throw new IOException("Invalid volume.");
                volume = value;
                evaluate("window.__tagsetControl?.('volume'," + volume + ")");
                break;
            }
            case "normalization":
                normalize = command.getBoolean("enabled");
                evaluate("window.__tagsetControl?.('normalization'," + normalize + ")");
                break;
            case "sleep-timer": {
                int minutes = command.getInt("minutes");
                if (minutes < 0 || minutes > 180) throw new IOException("Invalid sleep timer.");
                clock.removeCallbacks(expiry);
                expired = false;
                expiresAt = minutes == 0 ? null : System.currentTimeMillis() + minutes * 60_000L;
                if (expiresAt != null) clock.postDelayed(expiry, minutes * 60_000L);
                timerState();
                break;
            }
            case "playback-state":
                timerState();
                break;
            default:
                throw new IOException("Unsupported Android playback command.");
        }
    }

    private void layout(JSONObject command) throws JSONException {
        if (!command.getBoolean("visible")) {
            controls.bringToFront();
            view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            view.setLayoutParams(new FrameLayout.LayoutParams(-1, -1));
            return;
        }
        float scale = view.getResources().getDisplayMetrics().density;
        int x = Math.max(0, (int) (command.getDouble("x") * scale));
        int y = Math.max(0, (int) (command.getDouble("y") * scale));
        int width = Math.min(controls.getWidth() - x, (int) (command.getDouble("width") * scale));
        int height = Math.min(controls.getHeight() - y, (int) (command.getDouble("height") * scale));
        if (width <= 0 || height <= 0) return;
        FrameLayout.LayoutParams frame = new FrameLayout.LayoutParams(width, height);
        frame.leftMargin = x;
        frame.topMargin = y;
        view.setLayoutParams(frame);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        view.bringToFront();
        if (view.getUrl() == null) view.loadUrl(HOME);
    }

    private void evaluate(String code) {
        if (loaded && view.getUrl() != null && view.getUrl().startsWith(HOME))
            view.evaluateJavascript(code, null);
    }

    private void pause() {
        playing = false;
        evaluate("window.__tagsetAndroidPaused=true; window.__tagsetControl?.('pause')");
    }

    private static double seconds(JSONObject state, String key) {
        double value = state.optDouble(key, 0);
        return Double.isFinite(value) && value >= 0 ? value : 0;
    }

    private void playback(String raw) {
        try {
            Object value = new JSONTokener(raw).nextValue();
            if (!(value instanceof JSONObject)) return;
            JSONObject snapshot = (JSONObject) value;
            JSONObject state = snapshot.optJSONObject("state");
            if (state != null && "playback".equals(state.optString("type"))
                && token != null && token.equals(state.optString("loadToken"))) {
                publish.accept(TagSetActivity.json(
                    "type", "playback", "loadToken", token,
                    "videoId", state.optString("videoId", null),
                    "endedVideoId", state.optString("endedVideoId", null),
                    "title", state.optString("title"),
                    "artwork", state.optString("artwork", null),
                    "paused", state.optBoolean("paused", true),
                    "advertisement", state.optBoolean("advertisement"),
                    "position", seconds(state, "position"), "duration", seconds(state, "duration")));
            }
            JSONObject action = snapshot.optJSONObject("action");
            if (action != null && token != null && token.equals(action.optString("loadToken"))
                && "media-action".equals(action.optString("type"))
                && ("next".equals(action.optString("action")) || "previous".equals(action.optString("action"))))
                publish.accept(TagSetActivity.json("type", "media-action",
                    "action", action.getString("action"), "loadToken", token));
        } catch (JSONException ignored) {
            // The page can disappear while a poll is in flight.
        }
    }

    private void timerState() {
        if (expiresAt != null && expiresAt <= System.currentTimeMillis()) {
            clock.removeCallbacks(expiry);
            expiry.run();
            return;
        }
        publish.accept(TagSetActivity.json("type", "sleep-timer", "expiresAt", expiresAt, "expired", expired));
    }

    void start() {
        running = true;
        view.onResume();
        clock.post(poll);
        timerState();
    }

    void stop() {
        running = false;
        clock.removeCallbacks(poll);
        pause();
        view.onPause();
    }

    void destroy() {
        clock.removeCallbacksAndMessages(null);
        parent.removeView(view);
        view.destroy();
    }

    static JSONObject catalog(JSONObject request) throws Exception {
        String endpoint = request.getString("endpoint");
        if (!"search".equals(endpoint) && !"next".equals(endpoint) && !"browse".equals(endpoint)
            && !"player".equals(endpoint))
            throw new IOException("Invalid catalog request.");
        String version = "1." + LocalDate.now(ZoneOffset.UTC).format(DateTimeFormatter.BASIC_ISO_DATE) + ".01.00";
        JSONObject data = request.getJSONObject("body");
        data.put("context", TagSetActivity.json("client", TagSetActivity.json(
            "clientName", "WEB_REMIX", "clientVersion", version, "hl", "en", "gl", "US")));
        byte[] body = data.toString().getBytes(StandardCharsets.UTF_8);
        if (body.length > 65_536) throw new IOException("The catalog request is too large.");
        HttpURLConnection connection = (HttpURLConnection) new URL(HOME + "youtubei/v1/" + endpoint
            + "?prettyPrint=false").openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(25_000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            connection.setRequestProperty("Content-Type", "application/json");
            // Dalvik's default user agent causes the catalog to omit artist links.
            connection.setRequestProperty("User-Agent", "TagSet");
            connection.setRequestProperty("Origin", "https://music.youtube.com");
            connection.setRequestProperty("X-YouTube-Client-Name", "67");
            connection.setRequestProperty("X-YouTube-Client-Version", version);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(body);
            }
            if (connection.getResponseCode() != 200)
                throw new IOException("YouTube Music could not return this information. Check that the link is public.");
            try (InputStream input = connection.getInputStream()) {
                JSONObject result = new JSONObject(TagSetActivity.readText(input, 8 * 1024 * 1024));
                if (result.has("error")) throw new IOException("YouTube Music returned an unreadable response.");
                return result;
            }
        } finally {
            connection.disconnect();
        }
    }
}
