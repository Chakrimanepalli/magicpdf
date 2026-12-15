package com.chakrimanepalli.magicpdf;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;
import androidx.activity.EdgeToEdge;
import androidx.core.content.IntentCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(OpenedFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    // A PDF opened or shared from another app: copy it into the app's cache
    // and hand its path to the web side.
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
        if (uri == null) return;
        final Uri source = uri;
        new Thread(() -> {
            try {
                String name = displayName(source);
                File out = new File(getCacheDir(), "opened-" + System.currentTimeMillis() + ".pdf");
                try (InputStream in = getContentResolver().openInputStream(source); OutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                OpenedFilePlugin.deliver(out.getAbsolutePath(), name);
            } catch (Exception e) {
                Log.e("MagicPDF", "Could not open shared file", e);
            }
        }).start();
    }

    private String displayName(Uri uri) {
        String name = "document.pdf";
        if ("content".equals(uri.getScheme())) {
            try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
            } catch (Exception ignored) {}
        } else if (uri.getLastPathSegment() != null) {
            name = uri.getLastPathSegment();
        }
        return name;
    }
}
