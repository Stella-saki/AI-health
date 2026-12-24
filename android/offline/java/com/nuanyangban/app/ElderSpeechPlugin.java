package com.nuanyangban.app;

import android.Manifest;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;
import java.io.*;
import java.util.concurrent.*;
import java.util.zip.*;

@CapacitorPlugin(name="ElderSpeech", permissions={
    @Permission(alias="mic", strings={Manifest.permission.RECORD_AUDIO})
})
public class ElderSpeechPlugin extends Plugin {
    private static final int RATE = 16000;
    private static final String NAME = "vosk-model-small-cn-0.22";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Model model;
    private volatile boolean busy, stop, cancel;

    private Model openModel() throws IOException {
        File root = getContext().getNoBackupFilesDir();
        File dir = new File(root, NAME);
        File marker = new File(dir, ".ready");
        if (!marker.exists()) {
            try (ZipInputStream zip = new ZipInputStream(new BufferedInputStream(
                    getContext().getAssets().open(NAME + ".zip")))) {
                byte[] buffer = new byte[65536];
                ZipEntry entry;
                while ((entry = zip.getNextEntry()) != null) {
                    if (entry.isDirectory()) continue;
                    File file = new File(root, entry.getName());
                    if (!file.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator))
                        throw new IOException("Unexpected model path");
                    file.getParentFile().mkdirs();
                    try (OutputStream output = new BufferedOutputStream(new FileOutputStream(file))) {
                        int n;
                        while ((n = zip.read(buffer)) != -1) output.write(buffer, 0, n);
                    }
                }
            }
            marker.createNewFile();
        }
        return new Model(dir.getAbsolutePath());
    }

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "micResult");
        } else micResult(call);
    }

    @PermissionCallback
    private synchronized void micResult(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            call.reject("请到手机设置中允许暖阳伴使用麦克风");
            return;
        }
        if (busy || worker.isShutdown()) { call.reject("请稍后再试"); return; }
        stop = cancel = false;
        busy = true;
        worker.execute(() -> {
            String result = "", error = null;
            try {
                if (model == null) model = openModel();
                if (!stop && !cancel) result = record();
            } catch (Exception | LinkageError e) {
                android.util.Log.e("ElderSpeech", "Offline recognition failed", e);
                error = model == null ? "无法加载离线语音，请检查手机剩余空间" : "录音失败，请检查麦克风权限或关闭其他录音应用";
            }
            boolean discarded = cancel;
            busy = false;
            if (error != null) call.reject(error);
            else {
                JSObject response = new JSObject();
                response.put("cancelled", discarded);
                response.put("text", discarded ? "" : result);
                call.resolve(response);
            }
        });
    }

    private String record() throws Exception {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) throw new IOException("Unsupported microphone");
        try (Recognizer recognizer = new Recognizer(model, RATE)) {
            if (stop || cancel) return "";
            AudioRecord mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min * 2, RATE));
            try {
                mic.startRecording();
                if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING)
                    throw new IOException("Microphone unavailable");
                report("");
                short[] samples = new short[1600];
                String last = "";
                for (int total = 0; total < RATE * 25 && !stop && !cancel;) {
                    int count = mic.read(samples, 0, samples.length);
                    if (count <= 0) throw new IOException("Audio read failed");
                    total += count;
                    boolean end = recognizer.acceptWaveForm(samples, count);
                    String json = end ? recognizer.getResult() : recognizer.getPartialResult();
                    String text = new JSONObject(json).optString(end ? "text" : "partial").replace(" ", "").trim();
                    if (end && !text.isEmpty()) return text;
                    if (!last.equals(text)) { report(text); last = text; }
                }
                return cancel ? "" : new JSONObject(recognizer.getFinalResult()).optString("text").replace(" ", "").trim();
            } finally {
                mic.release();
            }
        }
    }

    private void report(String text) {
        JSObject data = new JSObject();
        data.put("text", text);
        notifyListeners("listening", data);
    }

    @PluginMethod
    public void finish(PluginCall call) {
        if (call.getBoolean("cancel", false)) cancel = true;
        stop = true;
        call.resolve();
    }

    @Override protected void handleOnPause() { cancel = true; }
    @Override protected synchronized void handleOnDestroy() {
        cancel = true;
        worker.execute(() -> { if (model != null) model.close(); });
        worker.shutdown();
    }
}
