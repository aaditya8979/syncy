package app.syncy.music;

import android.graphics.Color;
import android.media.AudioManager;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Hardware volume buttons always adjust media playback volume immediately
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        Window window = getWindow();
        if (window != null) {
            int obsidian = Color.parseColor("#06060e");
            window.setStatusBarColor(obsidian);
            window.setNavigationBarColor(obsidian);
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            // Required for seamless dual-deck crossfade, autoplay radio & Companion remote playback
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
        }
    }
}
