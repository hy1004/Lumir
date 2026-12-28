package com.lumir.mobile;

import android.graphics.Color;
import android.view.View;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 原生系统栏背景同步插件：
 * 在 Edge-to-Edge + 原生 WindowInsets padding 模式下，让状态栏与导航栏背后的底色
 * 与前端当前主题（浅色暖档案纸 / 护眼羊皮 / 墨夜深空）无缝一致。
 */
@CapacitorPlugin(name = "LumirChrome")
public class SystemChromePlugin extends Plugin {

    @PluginMethod
    public void setBarColor(final PluginCall call) {
        String raw = call.getString("color", "#F7F5F0");
        final int parsed;
        try {
            parsed = Color.parseColor(raw);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid color: " + raw);
            return;
        }

        getBridge().executeOnMainThread(() -> {
            if (getActivity() == null) {
                call.resolve();
                return;
            }
            View decor = getActivity().getWindow().getDecorView();
            decor.setBackgroundColor(parsed);
            View content = getActivity().findViewById(android.R.id.content);
            if (content != null) {
                content.setBackgroundColor(parsed);
            }
            call.resolve();
        });
    }
}
