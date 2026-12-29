package com.kwg.kivo;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

@CapacitorPlugin(name = "KivoMobile")
public class KivoMobilePlugin extends Plugin {
    private static final String PREFS = "kivo_mobile";
    private static final String SERVER_KEY = "kivo.mobile.server";

    @PluginMethod
    public void setServer(PluginCall call) {
        String origin = call.getString("origin");
        if (origin == null) {
            call.reject("서버 주소가 필요합니다.");
            return;
        }

        String normalized = normalizeServerOrigin(origin);
        if (normalized == null) {
            call.reject("올바른 KIVO 서버 주소가 아닙니다.");
            return;
        }

        // Capacitor invokes plugin methods on a worker thread, while WebView access must stay on the UI thread.
        getActivity().runOnUiThread(() -> {
            WebView webView = getBridge().getWebView();
            String current = webView == null ? null : webView.getUrl();
            if (current == null || !isTrustedCaller(current)) {
                call.reject("앱 연결 화면에서만 서버를 변경할 수 있습니다.");
                return;
            }

            preferences().edit().putString(SERVER_KEY, normalized).apply();
            call.resolve();
        });
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url == null) return null;
        String scheme = lower(url.getScheme());

        if ("kivo".equals(scheme)) {
            handleKivo(url);
            return Boolean.TRUE;
        }

        if (!"http".equals(scheme) && !"https".equals(scheme)) return null;

        String saved = savedServer();
        if (saved != null && url.getEncodedUserInfo() == null && sameOrigin(url, Uri.parse(saved))) {
            return Boolean.FALSE;
        }
        return null;
    }

    private void handleKivo(Uri url) {
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        String current = webView.getUrl();
        if (current == null || !isTrustedCaller(current)) return;

        String action = lower(url.getHost());
        if ("open".equals(action)) {
            String target = url.getQueryParameter("url");
            if (target != null) openExternal(target);
        } else if ("connect".equals(action)) {
            Uri local = Uri.parse(getBridge().getAppUrl())
                .buildUpon()
                .path("/")
                .clearQuery()
                .appendQueryParameter("change", "1")
                .build();
            webView.post(() -> webView.loadUrl(local.toString()));
        }
    }

    private void openExternal(String raw) {
        Uri target;
        try {
            target = Uri.parse(raw);
        } catch (Exception ignored) {
            return;
        }

        String scheme = lower(target.getScheme());
        if ("http".equals(scheme) || "https".equals(scheme)) {
            if (target.getHost() == null || target.getEncodedUserInfo() != null) return;
        } else if ("mailto".equals(scheme)) {
            if (raw.length() <= "mailto:".length()) return;
        } else {
            return;
        }

        try {
            getContext().startActivity(new Intent(Intent.ACTION_VIEW, target));
        } catch (ActivityNotFoundException ignored) {
            // No browser or mail app is installed; keep the current KIVO page open.
        }
    }

    private boolean isTrustedCaller(String currentRaw) {
        Uri current = Uri.parse(currentRaw);
        if (sameOrigin(current, Uri.parse(getBridge().getAppUrl()))) return true;
        String saved = savedServer();
        return saved != null && sameOrigin(current, Uri.parse(saved));
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String savedServer() {
        return preferences().getString(SERVER_KEY, null);
    }

    private static String normalizeServerOrigin(String raw) {
        String value = raw.trim();
        if (value.isEmpty() || value.contains("?") || value.contains("#")) return null;

        try {
            URI parsed = new URI(value);
            String scheme = lower(parsed.getScheme());
            if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
            if (parsed.getRawUserInfo() != null || parsed.getRawQuery() != null || parsed.getRawFragment() != null) {
                return null;
            }
            String host = parsed.getHost();
            if (host == null || host.isEmpty()) return null;
            String path = parsed.getRawPath();
            if (path != null && !path.isEmpty() && !path.equals("/")) return null;

            host = lower(host);
            if (isLoopback(host)) return null;

            int port = parsed.getPort();
            boolean defaultPort = ("http".equals(scheme) && port == 80) || ("https".equals(scheme) && port == 443);
            String hostForUrl = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;
            return scheme + "://" + hostForUrl + (port == -1 || defaultPort ? "" : ":" + port);
        } catch (URISyntaxException ignored) {
            return null;
        }
    }

    private static boolean isLoopback(String hostname) {
        String host = hostname.toLowerCase(Locale.ROOT);
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        return (
            "localhost".equals(host) ||
            host.endsWith(".localhost") ||
            "0.0.0.0".equals(host) ||
            host.startsWith("127.") ||
            "::".equals(host) ||
            "::1".equals(host) ||
            "0:0:0:0:0:0:0:0".equals(host) ||
            "0:0:0:0:0:0:0:1".equals(host) ||
            "::ffff:127.0.0.1".equals(host) ||
            "::ffff:7f00:1".equals(host)
        );
    }

    private static boolean sameOrigin(Uri first, Uri second) {
        if (first == null || second == null) return false;
        String firstScheme = lower(first.getScheme());
        String secondScheme = lower(second.getScheme());
        String firstHost = normalizedHost(first.getHost());
        String secondHost = normalizedHost(second.getHost());
        if (firstScheme.isEmpty() || secondScheme.isEmpty() || firstHost.isEmpty() || secondHost.isEmpty()) {
            return false;
        }
        return (
            firstScheme.equals(secondScheme) &&
            firstHost.equals(secondHost) &&
            effectivePort(first) == effectivePort(second)
        );
    }

    private static String normalizedHost(String host) {
        String value = lower(host);
        if (value.startsWith("[") && value.endsWith("]")) value = value.substring(1, value.length() - 1);
        return value;
    }

    private static int effectivePort(Uri uri) {
        if (uri.getPort() != -1) return uri.getPort();
        String scheme = lower(uri.getScheme());
        if ("http".equals(scheme)) return 80;
        if ("https".equals(scheme)) return 443;
        return -1;
    }

    private static String lower(String value) {
        return value == null ? "" : value.toLowerCase(Locale.ROOT);
    }
}
