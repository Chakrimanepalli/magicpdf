package com.chakrimanepalli.magicpdf;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Holds the last PDF another app asked MagicPDF to open, until the web side takes it.
@CapacitorPlugin(name = "OpenedFile")
public class OpenedFilePlugin extends Plugin {

    private static String pendingPath;
    private static String pendingName;
    private static OpenedFilePlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject result = new JSObject();
        synchronized (OpenedFilePlugin.class) {
            if (pendingPath != null) {
                result.put("path", pendingPath);
                result.put("name", pendingName);
                pendingPath = null;
                pendingName = null;
            }
        }
        call.resolve(result);
    }

    static void deliver(String path, String name) {
        synchronized (OpenedFilePlugin.class) {
            pendingPath = path;
            pendingName = name;
        }
        if (instance != null) instance.notifyListeners("fileOpened", new JSObject(), true);
    }
}
