package com.nuanyangban.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        try {
            registerPlugin(Class.forName("com.nuanyangban.app.ElderSpeechPlugin")
                .asSubclass(com.getcapacitor.Plugin.class));
        } catch (ClassNotFoundException ignored) {
            // Staff builds omit the offline model and microphone plugin.
        }
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
