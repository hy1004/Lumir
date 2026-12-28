package com.lumir.mobile;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * 原生 WebDAV HTTP 客户端插件（基于 OkHttp）。
 *
 * 为什么不直接用 CapacitorHttp：
 * - Android 原生 HttpURLConnection 会拒绝非标准 WebDAV 方法（PROPFIND / MKCOL）；
 * - OkHttp 原生支持完整 RFC 4918 WebDAV 方法、无浏览器 CORS 限制，且支持 120MB PDF 长超时传输；
 * - 内置 URL 协议白名单、云元数据/链路本地地址（含重定向每一跳）SSRF 拦截与 160MB 响应体上限保护。
 */
@CapacitorPlugin(name = "LumirWebDav")
public class WebDavPlugin extends Plugin {

    private static final int MAX_RESPONSE_BYTES = 160 * 1024 * 1024;
    private static final int IO_BUFFER_BYTES = 64 * 1024;

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private final OkHttpClient baseClient = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(300, TimeUnit.SECONDS)
        .writeTimeout(300, TimeUnit.SECONDS)
        .callTimeout(300, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .addNetworkInterceptor(chain -> {
            Request req = chain.request();
            validateHttpUrl(req.url());
            return chain.proceed(req);
        })
        .build();

    private static boolean hasControlChars(String raw) {
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return true;
            }
        }
        return false;
    }

    private static boolean isBlockedAddress(InetAddress addr) {
        if (addr.isLinkLocalAddress()) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (addr instanceof Inet4Address && raw.length == 4) {
            return (raw[0] & 0xff) == 169 && (raw[1] & 0xff) == 254;
        }
        if (addr instanceof Inet6Address && raw.length == 16) {
            // IPv4-mapped IPv6: ::ffff:169.254.x.x
            boolean isMappedV4 = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) {
                    isMappedV4 = false;
                    break;
                }
            }
            if (isMappedV4 && (raw[10] & 0xff) == 0xff && (raw[11] & 0xff) == 0xff) {
                return (raw[12] & 0xff) == 169 && (raw[13] & 0xff) == 254;
            }
            // fe80::/10 link-local
            int b0 = raw[0] & 0xff;
            int b1 = raw[1] & 0xff;
            if (b0 == 0xfe && (b1 & 0xc0) == 0x80) {
                return true;
            }
            // AWS IPv6 IMDS: fd00:ec2::254
            if (
                b0 == 0xfd && b1 == 0x00 &&
                (raw[2] & 0xff) == 0x0e && (raw[3] & 0xff) == 0xc2 &&
                raw[4] == 0 && raw[5] == 0 && raw[6] == 0 && raw[7] == 0 &&
                raw[8] == 0 && raw[9] == 0 && raw[10] == 0 && raw[11] == 0 &&
                raw[12] == 0 && raw[13] == 0 &&
                (raw[14] & 0xff) == 0x02 && (raw[15] & 0xff) == 0x54
            ) {
                return true;
            }
        }
        return false;
    }

    private static void validateHttpUrl(HttpUrl httpUrl) throws IOException {
        if (httpUrl == null) {
            throw new IOException("WebDAV 地址格式无效");
        }
        String scheme = httpUrl.scheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            throw new IOException("WebDAV 地址必须以 https:// 或 http:// 开头");
        }
        String host = httpUrl.host();
        if (host == null || host.trim().isEmpty()) {
            throw new IOException("WebDAV 地址缺少有效主机名");
        }
        String cleanHost = host.trim().toLowerCase(Locale.ROOT);
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) {
            cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        }
        while (cleanHost.endsWith(".")) {
            cleanHost = cleanHost.substring(0, cleanHost.length() - 1);
        }
        if (cleanHost.isEmpty()) {
            throw new IOException("WebDAV 地址缺少有效主机名");
        }
        if (
            "metadata.google.internal".equals(cleanHost) ||
            "metadata.goog".equals(cleanHost) ||
            "instance-data".equals(cleanHost) ||
            "169.254.169.254".equals(cleanHost) ||
            "169.254.170.2".equals(cleanHost) ||
            "fd00:ec2::254".equals(cleanHost)
        ) {
            throw new IOException("安全限制：禁止连接到云元数据地址");
        }
        try {
            InetAddress[] addresses = InetAddress.getAllByName(cleanHost);
            for (InetAddress addr : addresses) {
                if (isBlockedAddress(addr)) {
                    throw new IOException("安全限制：禁止连接到云元数据或链路本地地址");
                }
            }
        } catch (UnknownHostException ignored) {
            // 域名暂无法解析时交由后续 OkHttp 连接流程报错；此处仅阻断可解析到元数据/链路本地的地址
        }
    }

    private static byte[] readBytesBounded(ResponseBody body, int maxBytes) throws IOException {
        long contentLength = body.contentLength();
        if (contentLength > maxBytes) {
            throw new IOException("响应体超过安全上限 (160MB)");
        }
        try (InputStream in = body.byteStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(
                contentLength > 0 ? (int) Math.min(contentLength, 64 * 1024) : 8192
            );
            byte[] buffer = new byte[IO_BUFFER_BYTES];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > maxBytes) {
                    throw new IOException("响应体超过安全上限 (160MB)");
                }
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String url = call.getString("url");
        final String methodRaw = call.getString("method", "GET");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少请求 URL");
            return;
        }
        final String trimmedUrl = url.trim();
        if (hasControlChars(trimmedUrl)) {
            call.reject("WebDAV 地址包含非法控制字符");
            return;
        }
        final HttpUrl parsedUrl = HttpUrl.parse(trimmedUrl);
        if (parsedUrl == null) {
            call.reject("WebDAV 地址格式无效，请检查是否以 https:// 或 http:// 开头");
            return;
        }
        final String method = methodRaw.trim().toUpperCase(Locale.ROOT);
        final JSObject headersObj = call.getObject("headers", new JSObject());
        final String bodyBase64 = call.getString("bodyBase64");
        final String bodyText = call.getString("bodyText");
        final String responseType = call.getString("responseType", "text");
        final Integer timeoutMs = call.getInt("timeoutMs");

        executor.execute(() -> {
            try {
                validateHttpUrl(parsedUrl);

                OkHttpClient client = baseClient;
                if (timeoutMs != null && timeoutMs > 0) {
                    client = baseClient
                        .newBuilder()
                        .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                        .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                        .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                        .build();
                }

                Request.Builder builder = new Request.Builder()
                    .url(parsedUrl)
                    .header("User-Agent", "LumirMobile/2.1");

                String contentType = null;
                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = headersObj.getString(key);
                        if (value != null) {
                            builder.header(key, value);
                            if ("content-type".equalsIgnoreCase(key)) {
                                contentType = value;
                            }
                        }
                    }
                }

                MediaType mediaType = contentType != null ? MediaType.parse(contentType) : null;
                RequestBody requestBody = null;
                if (bodyBase64 != null) {
                    byte[] raw = Base64.decode(bodyBase64, Base64.DEFAULT);
                    requestBody = RequestBody.create(raw, mediaType);
                } else if (bodyText != null) {
                    byte[] raw = bodyText.getBytes(StandardCharsets.UTF_8);
                    requestBody = RequestBody.create(raw, mediaType);
                } else if ("PUT".equals(method) || "POST".equals(method) || "PATCH".equals(method)) {
                    requestBody = RequestBody.create(new byte[0], mediaType);
                }

                builder.method(method, requestBody);

                try (Response response = client.newCall(builder.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    ResponseBody respBody = response.body();
                    if (respBody != null) {
                        byte[] bytes = readBytesBounded(respBody, MAX_RESPONSE_BYTES);
                        if ("base64".equalsIgnoreCase(responseType)) {
                            result.put("bodyBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                        } else {
                            result.put("bodyText", new String(bytes, StandardCharsets.UTF_8));
                        }
                    } else {
                        if ("base64".equalsIgnoreCase(responseType)) {
                            result.put("bodyBase64", "");
                        } else {
                            result.put("bodyText", "");
                        }
                    }
                    call.resolve(result);
                }
            } catch (IOException | IllegalArgumentException e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
