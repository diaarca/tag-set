package dev.diaarca.tagset;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.AtomicFile;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

public final class TagSetActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String INDEX = ORIGIN + "/index.html";
    private static final int BACKGROUND = Color.rgb(16, 16, 35);
    private static final int LIMIT = 8 * 1024 * 1024;
    private static final int PICK_IMPORT = 1;
    private static final int PICK_EXPORT = 2;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView controls;
    private YouTubeMusic music;
    private WebMessagePort port;
    private ValueCallback<Uri[]> importFile;
    private JSONObject exportRequest;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        FrameLayout root = new FrameLayout(this);
        FrameLayout content = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        root.addView(content, new FrameLayout.LayoutParams(-1, -1));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                content.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return insets;
            });
        }
        setContentView(root);
        controls = webView();
        music = new YouTubeMusic(this, content, controls, this::publish);
        content.addView(controls, new FrameLayout.LayoutParams(-1, -1));
        controls.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request.isForMainFrame();
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getAuthority()))
                    return request.isForMainFrame() ? missingAsset() : null;
                String name = uri.getPath();
                String mime;
                if (name == null) return missingAsset();
                switch (name) {
                    case "/index.html": mime = "text/html"; break;
                    case "/host.js":
                    case "/app.js": mime = "text/javascript"; break;
                    case "/style.css": mime = "text/css"; break;
                    case "/icon.png": mime = "image/png"; break;
                    default: return missingAsset();
                }
                try {
                    return new WebResourceResponse(mime, "UTF-8", getAssets().open(name.substring(1)));
                } catch (IOException error) {
                    return missingAsset();
                }
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!INDEX.equals(url)) return;
                if (port != null) port.close();
                WebMessagePort[] channel = view.createWebMessageChannel();
                port = channel[0];
                port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort endpoint, WebMessage message) {
                        if (port == endpoint) receive(message.getData());
                    }
                });
                view.postWebMessage(new WebMessage("tagset-android", new WebMessagePort[]{channel[1]}), Uri.parse(ORIGIN));
            }
        });
        controls.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                        FileChooserParams params) {
                if (importFile != null || exportRequest != null) return false;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/json");
                try {
                    startActivityForResult(intent, PICK_IMPORT);
                    importFile = callback;
                    return true;
                } catch (android.content.ActivityNotFoundException error) {
                    Toast.makeText(TagSetActivity.this, "The file picker is unavailable.", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });
        controls.loadUrl(INDEX);
    }

    WebView webView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(BACKGROUND);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setAllowContentAccess(false);
        return view;
    }

    private static WebResourceResponse missingAsset() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
            java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void receive(String data) {
        if (data == null || data.length() > 4 * LIMIT + 10_000) return;
        JSONObject message;
        try {
            message = new JSONObject(data);
        } catch (JSONException error) {
            return;
        }
        boolean request = "request".equals(message.optString("type"));
        try {
            if (!request) {
                music.command(message);
                return;
            }
            if ("exportLibrary".equals(message.optString("operation"))) {
                if (exportRequest != null || importFile != null) throw new IOException("A file picker is already open.");
                libraryBytes(message.getString("payload"));
                startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/json")
                    .putExtra(Intent.EXTRA_TITLE, "tagset-library.json"), PICK_EXPORT);
                exportRequest = message;
                return;
            }
            io.execute(() -> {
                try {
                    respond(message, request(message), null);
                } catch (Exception error) {
                    respond(message, null, errorText(error));
                }
            });
        } catch (Exception error) {
            if (request) respond(message, null, errorText(error));
            else publish(json("error", errorText(error)));
        }
    }

    private Object request(JSONObject message) throws Exception {
        switch (message.getString("operation")) {
            case "readLibrary":
                return read(new AtomicFile(new File(getFilesDir(), "library.json")));
            case "readListeningHistory":
                return read(new AtomicFile(new File(getFilesDir(), "listening-history.json")));
            case "writeLibrary":
            case "writeListeningHistory": {
                JSONObject payload = message.getJSONObject("payload");
                String filename = message.getString("operation").equals("writeLibrary")
                    ? "library.json" : "listening-history.json";
                AtomicFile file = new AtomicFile(new File(getFilesDir(), filename));
                String previous = payload.isNull("previous") ? null : payload.getString("previous");
                if (!Objects.equals(read(file), previous))
                    throw new IOException("The library changed. Reload it before editing again.");
                write(file, libraryBytes(payload.getString("data")));
                return null;
            }
            case "readPreferences":
                return read(new AtomicFile(new File(getFilesDir(), "preferences.json")));
            case "writePreferences": {
                String value = message.getString("payload");
                if (value.length() > 16_384) throw new IOException("Settings are too large.");
                write(new AtomicFile(new File(getFilesDir(), "preferences.json")), libraryBytes(value));
                return null;
            }
            case "catalog":
                return YouTubeMusic.catalog(message.getJSONObject("payload"));
            default:
                throw new IOException("Unsupported Android operation.");
        }
    }

    private static String read(AtomicFile file) throws IOException {
        try (InputStream stream = file.openRead()) {
            return readText(stream, LIMIT);
        } catch (FileNotFoundException error) {
            if (file.getBaseFile().exists()) throw error;
            return null;
        }
    }

    private static void write(AtomicFile file, byte[] bytes) throws IOException {
        FileOutputStream stream = file.startWrite();
        try {
            stream.write(bytes);
            file.finishWrite(stream);
        } catch (IOException error) {
            file.failWrite(stream);
            throw error;
        }
    }

    private static byte[] libraryBytes(String data) throws IOException, JSONException {
        byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > LIMIT) throw new IOException("The library exceeds the 8 MiB storage limit.");
        new JSONObject(data);
        return bytes;
    }

    static String readText(InputStream stream, int limit) throws IOException {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int count; (count = stream.read(buffer)) != -1;) {
            if (data.size() + count > limit) throw new IOException("The response is too large.");
            data.write(buffer, 0, count);
        }
        return data.toString("UTF-8");
    }

    static JSONObject json(Object... fields) {
        JSONObject value = new JSONObject();
        try {
            for (int i = 0; i < fields.length; i += 2)
                value.put((String) fields[i], fields[i + 1] == null ? JSONObject.NULL : fields[i + 1]);
        } catch (JSONException error) {
            throw new IllegalArgumentException(error);
        }
        return value;
    }

    private static String errorText(Exception error) {
        return error.getMessage() == null ? "The Android operation could not be completed." : error.getMessage();
    }

    private void respond(JSONObject request, Object result, String error) {
        JSONObject response = json("type", "response", "requestId", request.optString("requestId"),
                                   "result", result);
        if (error != null) response = json("type", "response", "requestId",
                                           request.optString("requestId"), "error", error);
        publish(response);
    }

    private void publish(JSONObject message) {
        runOnUiThread(() -> {
            if (port != null) port.postMessage(new WebMessage(message.toString()));
        });
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        Uri uri = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (uri != null && !"content".equals(uri.getScheme())) uri = null;
        if (requestCode == PICK_IMPORT && importFile != null) {
            importFile.onReceiveValue(uri == null ? null : new Uri[]{uri});
            importFile = null;
        } else if (requestCode == PICK_EXPORT && exportRequest != null) {
            JSONObject request = exportRequest;
            exportRequest = null;
            if (uri == null) {
                respond(request, null, "Export cancelled.");
                return;
            }
            Uri destination = uri;
            io.execute(() -> {
                try (OutputStream stream = getContentResolver().openOutputStream(destination, "wt")) {
                    if (stream == null) throw new IOException("The export file could not be opened.");
                    stream.write(libraryBytes(request.getString("payload")));
                } catch (Exception error) {
                    respond(request, null, errorText(error));
                    return;
                }
                respond(request, null, null);
            });
        }
    }

    @Override protected void onStart() {
        super.onStart();
        music.start();
    }

    @Override protected void onStop() {
        music.stop();
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (port != null) port.close();
        port = null;
        io.shutdownNow();
        music.destroy();
        ((ViewGroup) controls.getParent()).removeView(controls);
        controls.destroy();
        super.onDestroy();
    }
}
