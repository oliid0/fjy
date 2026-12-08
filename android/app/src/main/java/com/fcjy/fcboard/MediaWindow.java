package com.fcjy.fcboard;

import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.SeekBar;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.JSObject;
import java.util.Locale;

/** The movable player stays above the board and leaves the surrounding board interactive. */
@UnstableApi
final class MediaWindow {
    private static final int SEEK_STEPS = 10_000;
    private static final float[] SPEEDS = {.25f, .5f, .75f, 1, 1.25f, 1.5f, 2, 2.5f, 3};

    private final Activity activity;
    private final VisualDialog dialog;
    private final FrameLayout root;
    private final PlayerView video;
    private final PlayerView camera;
    private final Player cameraPlayer;
    private final boolean embedded;
    private boolean swapped;
    private Long pendingPosition;
    private final LinearLayout header;
    private final LinearLayout controls;
    private final LinearLayout recordingTransport;
    private final LinearLayout enhancement;
    private final TextView title;
    private final TextView time;
    private final TextView status;
    private final TextView error;
    private final TextView boost;
    private final SeekBar progress;
    private final SeekBar strength;
    private final Button previous;
    private final Button play;
    private final Button next;
    private final Button speed;
    private final Button enhance;
    private final Button fullscreen;
    private final Button resize;
    private final SeekBar volume;
    private final Player player;
    private final VoiceEnhancementProcessor processor;
    private final JSObject labels;
    private final String[] levels;
    private final View board;
    private final View.OnLayoutChangeListener boardLayout = (view, l, t, r, b, oldL, oldT, oldR, oldB) -> layout();
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            updateProgress();
            syncCamera(false);
            if (player.isPlaying()) root.postDelayed(this, 250);
        }
    };

    private final java.util.function.Consumer<JSObject> movedWindow;
    private float cssScale = 1;
    private boolean visual;
    private boolean expanded;
    private boolean embeddedVisible;
    private boolean seekDragging;
    private boolean selectedOnBoard;
    private boolean controlsVisible = true;
    private boolean hasAudio = true;
    private int barsToRestore;
    private PlaybackParameters beforeBoost;
    private int left;
    private int top;
    private int width;
    private int height;

    private final Player.Listener cameraLayout = new Player.Listener() {
        @Override public void onVideoSizeChanged(androidx.media3.common.VideoSize size) {
            placePair();
        }
    };

    private final Runnable hideRecordingControls = () -> {
        if (!seekDragging) setControlsVisible(false);
    };

    MediaWindow(Activity activity, Player player, VoiceEnhancementProcessor processor,
                JSObject labels, Runnable close, java.util.function.Consumer<JSObject> movedWindow,
                boolean embedded, Player cameraPlayer) {
        this.movedWindow = movedWindow;
        this.activity = activity;
        this.player = player;
        this.cameraPlayer = cameraPlayer;
        this.embedded = embedded;
        this.processor = processor;
        this.labels = labels;
        board = activity.findViewById(android.R.id.content);
        levels = new String[]{label("off", "Off"), label("low", "Low"),
            label("medium", "Medium"), label("high", "High")};

        dialog = new VisualDialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCanceledOnTouchOutside(false);
        root = new FrameLayout(activity);
        root.setBackgroundColor(embedded ? 0xfff4f0e6 : 0xff151619);
        video = embedded ? recordingSurface() : new PlayerView(activity);
        video.setUseController(false);
        if (!embedded) video.setResizeMode(androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
        video.setPlayer(player);
        root.addView(video, new FrameLayout.LayoutParams(-1, -1));
        camera = cameraPlayer == null ? null : recordingSurface();
        if (camera != null) {
            camera.setPlayer(cameraPlayer);
            root.addView(camera, new FrameLayout.LayoutParams(-1, -1));
            cameraPlayer.addListener(cameraLayout);
        }
        if (embedded) root.addOnLayoutChangeListener((view, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            if (r - l != oldR - oldL || b - t != oldB - oldT) placePair();
        });
        if (!embedded) bindVideoGestures();
        else if (camera == null) video.setOnClickListener(this::tapRecordingVideo);

        header = row();
        header.setBackgroundColor(0xdd222328);
        title = text();
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        title.setPadding(dp(12), 0, dp(8), 0);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        title.setOnTouchListener(windowDrag());
        header.addView(button("×", label("close", "Close"), close));
        root.addView(header, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));

        controls = column();
        controls.setBackgroundColor(embedded ? 0xfff4f0e6 : 0xdd222328);
        root.addView(controls, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        enhancement = column();
        enhancement.setPadding(dp(8), 0, dp(8), 0);
        LinearLayout.LayoutParams panelSize = new LinearLayout.LayoutParams(dp(176), -2);
        panelSize.gravity = Gravity.CENTER_HORIZONTAL;
        controls.addView(enhancement, panelSize);
        enhancement.setVisibility(View.GONE);
        strength = new SeekBar(activity);
        strength.setMax(levels.length - 1);
        android.content.res.ColorStateList accent = android.content.res.ColorStateList.valueOf(0xff60c8c0);
        strength.setProgressTintList(accent);
        strength.setThumbTintList(accent);
        strength.setContentDescription(label("enhance", "Voice enhancement"));
        GradientDrawable dot = new GradientDrawable();
        dot.setShape(GradientDrawable.OVAL);
        dot.setColor(Color.WHITE);
        dot.setSize(dp(4), dp(4));
        strength.setTickMark(dot);
        enhancement.addView(strength, new LinearLayout.LayoutParams(-1, dp(36)));
        status = text();
        status.setGravity(Gravity.CENTER);
        enhancement.addView(status, new LinearLayout.LayoutParams(-1, -2));
        strength.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar bar) {}
            @Override public void onStopTrackingTouch(SeekBar bar) {}
            @Override public void onProgressChanged(SeekBar bar, int value, boolean user) {
                if (user) {
                    processor.setLevel(value);
                    updateEnhancement();
                }
            }
        });

        LinearLayout timeline = row();
        timeline.setPadding(dp(6), 0, dp(9), 0);
        progress = new SeekBar(activity);
        progress.setContentDescription(label("seek", "Playback position"));
        progress.setMax(SEEK_STEPS);
        timeline.addView(progress, new LinearLayout.LayoutParams(0, dp(36), 1));
        time = text();
        time.setTextSize(12);
        timeline.addView(time);
        controls.addView(timeline);
        progress.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar bar) {
                seekDragging = true;
                if (embedded) root.removeCallbacks(hideRecordingControls);
            }
            @Override public void onProgressChanged(SeekBar bar, int value, boolean user) {
                if (user && player.getDuration() > 0) {
                    long position = player.getDuration() * value / SEEK_STEPS;
                    if (seekDragging) showTime(position);
                    else seek(position);
                }
            }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                seekDragging = false;
                if (player.getDuration() > 0) seek(player.getDuration() * bar.getProgress() / SEEK_STEPS);
                scheduleRecordingControls();
            }
        });

        HorizontalScrollView scroll = new HorizontalScrollView(activity);
        scroll.setHorizontalScrollBarEnabled(false);
        scroll.setFillViewport(true);
        if (!embedded) controls.addView(scroll);
        LinearLayout buttons = row();
        buttons.setGravity(Gravity.CENTER);
        if (!embedded) scroll.addView(buttons);
        recordingTransport = embedded ? buttons : null;
        previous = embedded ? button("−10", label("rewind", "Back 10 seconds"),
            () -> seek(player.getCurrentPosition() - (visual ? 10000 : 15000)))
            : button("⏮", label("previous", "Previous track"), () -> moveTrack(false));
        play = button("▶", label("play", "Play"), this::togglePlayback);
        next = embedded ? button("+10", label("forward", "Forward 10 seconds"),
            () -> seek(player.getCurrentPosition() + (visual ? 10000 : 15000)))
            : button("⏭", label("next", "Next track"), () -> moveTrack(true));
        speed = button("1×", label("speed", "Playback speed"), this::chooseSpeed);
        enhance = button(label("enhance", "Enhance"), label("enhance", "Voice enhancement"), () -> {
            enhancement.setVisibility(enhancement.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
        });
        fullscreen = button("⛶", label("fullscreen", "Full screen"), this::toggleFullscreen);
        for (Button control : embedded ? new Button[]{previous, play, next}
                                       : new Button[]{previous, play, next, speed, enhance, fullscreen}) {
            buttons.addView(control);
        }
        if (embedded) {
            FrameLayout.LayoutParams position = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.TOP | Gravity.RIGHT);
            position.setMargins(0, dp(8), dp(8), 0);
            root.addView(fullscreen, position);
            fullscreen.setMinWidth(0);
        }

        volume = new SeekBar(activity);
        volume.setContentDescription(label("volume", "Volume"));
        volume.setMax(100);
        volume.setProgress(Math.round(player.getVolume() * 100));
        volume.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar bar) {}
            @Override public void onStopTrackingTouch(SeekBar bar) {}
            @Override public void onProgressChanged(SeekBar bar, int value, boolean user) {
                if (user) player.setVolume(value / 100f);
            }
        });
        if (!embedded) buttons.addView(volume, new LinearLayout.LayoutParams(dp(96), dp(44)));

        error = text();
        error.setPadding(dp(12), dp(4), dp(12), dp(4));
        error.setVisibility(View.GONE);
        controls.addView(error);
        boost = text();
        boost.setText("2×");
        boost.setGravity(Gravity.CENTER);
        boost.setPadding(dp(12), dp(6), dp(12), dp(6));
        boost.setBackgroundColor(0xdd222328);
        boost.setVisibility(View.GONE);
        FrameLayout.LayoutParams boostPosition = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        boostPosition.topMargin = dp(48);
        root.addView(boost, boostPosition);
        resize = button("", label("size", "Display size"), this::cycleVideoSize);
        resize.setMinimumWidth(0);
        resize.setMinWidth(0);
        resize.setMinimumHeight(0);
        resize.setMinHeight(0);
        resize.setPadding(0, 0, 0, 0);
        resize.setBackgroundResource(R.drawable.factory_web_resize);
        resize.setOnTouchListener(videoResize());
        resize.setVisibility(View.GONE);
        root.addView(resize, new FrameLayout.LayoutParams(dp(28), dp(28), Gravity.BOTTOM | Gravity.RIGHT));
        if (embedded) {
            GradientDrawable rounded = new GradientDrawable();
            rounded.setColor(0xfff4f0e6);
            rounded.setCornerRadius(dp(12));
            root.setBackground(rounded);
            root.setClipToOutline(true);
        }
        dialog.setContentView(root);
        if (embedded) {
            dialog.setOnKeyListener((dialog, key, event) -> {
                if (expanded && key == android.view.KeyEvent.KEYCODE_BACK) {
                    if (event.getAction() == android.view.KeyEvent.ACTION_UP) toggleFullscreen();
                    return true;
                }
                return false;
            });
        }
        dialog.setOnDismissListener(ignored -> close.run());
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL);
            window.setGravity(Gravity.TOP | Gravity.LEFT);
        }
    }

    private PlayerView recordingSurface() {
        return (PlayerView) activity.getLayoutInflater().inflate(R.layout.recording_video_surface, root, false);
    }

    private FrameLayout.LayoutParams fittedVideo(Player source, int width, int height) {
        androidx.media3.common.VideoSize size = source.getVideoSize();
        float ratio = size.width > 0 && size.height > 0 && size.pixelWidthHeightRatio > 0
            ? size.width * size.pixelWidthHeightRatio / size.height : 16f / 9f;
        int fittedWidth = Math.min(width, Math.max(1, Math.round(height * ratio)));
        int fittedHeight = Math.max(1, Math.round(fittedWidth / ratio));
        return new FrameLayout.LayoutParams(fittedWidth, fittedHeight, Gravity.TOP | Gravity.LEFT);
    }

    private void placePair() {
        if (!embedded || root.getWidth() <= 0 || root.getHeight() <= 0) return;
        PlayerView main = swapped ? camera : video;
        FrameLayout.LayoutParams mainBounds = fittedVideo(swapped ? cameraPlayer : player,
            root.getWidth(), root.getHeight());
        mainBounds.leftMargin = (root.getWidth() - mainBounds.width) / 2;
        mainBounds.topMargin = (root.getHeight() - mainBounds.height) / 2;
        main.setLayoutParams(mainBounds);
        if (camera == null) return;
        PlayerView inset = swapped ? video : camera;
        FrameLayout.LayoutParams insetBounds = fittedVideo(swapped ? player : cameraPlayer,
            Math.max(1, Math.round(mainBounds.width * .30f)),
            Math.max(1, Math.round(mainBounds.height * .36f)));
        int gap = Math.min(dp(8), Math.min(mainBounds.width, mainBounds.height) / 12);
        insetBounds.leftMargin = mainBounds.leftMargin + mainBounds.width - insetBounds.width - gap;
        insetBounds.topMargin = mainBounds.topMargin + mainBounds.height - insetBounds.height - gap;
        inset.setLayoutParams(insetBounds);
        main.setClipToOutline(false);
        inset.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override public void getOutline(View view, android.graphics.Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(8));
            }
        });
        inset.setClipToOutline(true);
        main.setOnClickListener(this::tapRecordingVideo);
        main.setContentDescription(null);
        inset.setContentDescription(label("swap", "Swap camera and screen"));
        inset.setOnClickListener(view -> {
            swapped = !swapped;
            placePair();
        });
        inset.bringToFront();
        controls.bringToFront();
        if (recordingTransport != null) recordingTransport.bringToFront();
        fullscreen.bringToFront();
    }

    void syncCamera(boolean seek) {
        if (cameraPlayer == null) return;
        long position = player.getCurrentPosition();
        if (seek || Math.abs(cameraPlayer.getCurrentPosition() - position) > 300) cameraPlayer.seekTo(position);
        if (player.isPlaying() && cameraPlayer.getPlaybackState() != Player.STATE_ENDED) {
            cameraPlayer.play();
        } else {
            cameraPlayer.pause();
        }
    }

    void seek(long position) {
        if (player.getDuration() <= 0) {
            if (embedded) pendingPosition = position;
            return;
        }
        if (!player.isCurrentMediaItemSeekable()) return;
        long time = Math.max(0, Math.min(player.getDuration(), position));
        player.seekTo(time);
        if (cameraPlayer != null) cameraPlayer.seekTo(time);
        scheduleRecordingControls();
    }

    void show() {
        if (!embedded || embeddedVisible) dialog.show();
        board.addOnLayoutChangeListener(boardLayout);
        readItem();
        update();
    }

    void close() {
        board.removeOnLayoutChangeListener(boardLayout);
        root.removeCallbacks(tick);
        root.removeCallbacks(hideRecordingControls);
        video.setPlayer(null);
        if (camera != null) {
            cameraPlayer.removeListener(cameraLayout);
            camera.setPlayer(null);
        }
        dialog.setOnDismissListener(null);
        dialog.dismiss();
    }

    void readItem() {
        MediaItem item = player.getCurrentMediaItem();
        title.setText(item == null || item.mediaMetadata.title == null
            ? label("title", "Multimedia") : item.mediaMetadata.title);
        updateMode(item != null && Integer.valueOf(MediaMetadata.MEDIA_TYPE_VIDEO).equals(item.mediaMetadata.mediaType));
    }

    void fitVideo(androidx.media3.common.VideoSize size) {
        if (embedded) {
            placePair();
            return;
        }
        if (size.width <= 0 || size.height <= 0 || width <= 0 || height <= 0) return;
        float ratio = size.width * size.pixelWidthHeightRatio / size.height;
        int fitWidth = Math.min(width, Math.max(1, Math.round(height * ratio)));
        int fitHeight = Math.max(1, Math.round(fitWidth / ratio));
        if (fitWidth == width && fitHeight == height) return;
        JSObject delta = new JSObject().put("dw", (fitWidth - width) / cssScale)
            .put("dh", (fitHeight - height) / cssScale);
        width = fitWidth;
        height = fitHeight;
        layout();
        movedWindow.accept(delta);
    }

    void readTracks(Tracks tracks) {
        hasAudio = tracks.isEmpty() || tracks.isTypeSelected(C.TRACK_TYPE_AUDIO);
        if (!tracks.isEmpty()) updateMode(tracks.isTypeSelected(C.TRACK_TYPE_VIDEO));
        updateEnhancement();
    }

    private void updateMode(boolean showVideo) {
        boolean changed = visual != showVideo;
        visual = showVideo;
        if (!visual) {
            endBoost();
            if (expanded) toggleFullscreen();
        }
        video.setVisibility(visual ? View.VISIBLE : View.GONE);
        fullscreen.setVisibility(visual ? View.VISIBLE : View.GONE);
        if (embedded) {
            ViewGroup parent = (ViewGroup) recordingTransport.getParent();
            ViewGroup nextParent = visual ? root : controls;
            if (parent != nextParent) {
                if (parent != null) parent.removeView(recordingTransport);
                if (visual) {
                    root.addView(recordingTransport, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
                } else {
                    controls.addView(recordingTransport);
                }
            }
            setRecordingGlyph(previous, 0);
            setRecordingGlyph(next, 1);
            setRecordingGlyph(fullscreen, 4);
            controls.setBackgroundColor(visual ? 0xbe222328 : 0xfff4f0e6);
            styleRecordingButton(fullscreen);
            for (Button control : new Button[]{previous, play, next}) styleRecordingButton(control);
            if (camera != null) placePair();
        }
        resize.setVisibility(visual && !embedded && !expanded ? View.VISIBLE : View.GONE);
        FrameLayout.LayoutParams bounds = (FrameLayout.LayoutParams) controls.getLayoutParams();
        bounds.topMargin = visual || embedded ? 0 : dp(48);
        controls.setLayoutParams(bounds);
        if (changed || !visual) setControlsVisible(embedded || !visual);
        layout();
    }

    boolean isEmbedded() { return embedded; }

    void update() {
        if (pendingPosition != null && player.getDuration() > 0) {
            long position = pendingPosition;
            pendingPosition = null;
            seek(position);
        }
        previous.setEnabled(embedded ? player.isCurrentMediaItemSeekable() : player.hasPreviousMediaItem());
        next.setEnabled(embedded ? player.isCurrentMediaItemSeekable() : player.hasNextMediaItem());
        boolean playing = player.getPlayWhenReady() && player.getPlaybackState() != Player.STATE_ENDED
            && player.getPlayerError() == null;
        if (embedded) setRecordingGlyph(play, playing ? 3 : 2);
        else play.setText(playing ? "Ⅱ" : "▶");
        play.setContentDescription(playing ? label("pause", "Pause") : label("play", "Play"));
        if (embedded && !playing) setControlsVisible(true);
        scheduleRecordingControls();
        speed.setText(speedLabel(player.getPlaybackParameters().speed));
        video.setKeepScreenOn(visual && player.isPlaying());
        root.removeCallbacks(tick);
        tick.run();
        updateEnhancement();
    }

    void updateEnhancement() {
        int level = processor.level();
        strength.setProgress(level);
        strength.setEnabled(hasAudio);
        volume.setEnabled(hasAudio);
        enhance.setEnabled(hasAudio);
        if (!hasAudio) enhancement.setVisibility(View.GONE);
        VoiceEnhancementProcessor.Status state = processor.status();
        enhance.setText(label("enhance", "Enhance") + (state == VoiceEnhancementProcessor.Status.ERROR
            ? " !" : level > 0 ? " · " + levels[level] : ""));
        if (android.os.Build.VERSION.SDK_INT >= 30) strength.setStateDescription(levels[level]);
        String message;
        switch (state) {
            case LOADING: message = label("loading", "Loading voice enhancement…"); break;
            case ERROR: message = label("unavailable", "Voice enhancement is unavailable. Original audio is playing."); break;
            default: message = "";
        }
        status.setText(message);
        status.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    void showError(String message) {
        error.setText(message);
        error.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
        if (!message.isEmpty()) setControlsVisible(true);
    }

    private void updateProgress() {
        long duration = player.getDuration();
        boolean seekable = duration > 0 && player.isCurrentMediaItemSeekable();
        progress.setEnabled(seekable);
        if (seekDragging) return;
        long position = player.getCurrentPosition();
        progress.setProgress(duration > 0 ? (int) Math.min(SEEK_STEPS, position * SEEK_STEPS / duration) : 0);
        showTime(position);
    }

    private void showTime(long position) {
        long duration = player.getDuration();
        time.setText(embedded ? clock(position) + "    −" + clock(Math.max(0, duration - position))
            : clock(position) + " / " + clock(duration));
    }

    private static String clock(long millis) {
        if (millis == C.TIME_UNSET) return "–:––";
        long seconds = Math.max(0, millis / 1000);
        if (seconds >= 3600) {
            return String.format(Locale.ROOT, "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60);
        }
        return String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60);
    }

    private void togglePlayback() {
        int state = player.getPlaybackState();
        if (player.getPlayWhenReady() && (state == Player.STATE_READY || state == Player.STATE_BUFFERING)) {
            player.pause();
        } else {
            play();
        }
    }

    void play() {
        if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
        if (player.getPlaybackState() == Player.STATE_ENDED) player.seekToDefaultPosition();
        player.play();
    }

    void moveTrack(boolean forward) {
        if (forward && player.hasNextMediaItem()) player.seekToNextMediaItem();
        else if (!forward && player.hasPreviousMediaItem()) player.seekToPreviousMediaItem();
        else return;
        if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
    }

    private void chooseSpeed() {
        PopupMenu menu = new PopupMenu(activity, speed);
        for (int i = 0; i < SPEEDS.length; i++) {
            menu.getMenu().add(0, i, i, speedLabel(SPEEDS[i]));
        }
        menu.setOnMenuItemClickListener(item -> {
            player.setPlaybackSpeed(SPEEDS[item.getItemId()]);
            return true;
        });
        menu.show();
    }

    private static String speedLabel(float rate) {
        return (rate == (int) rate ? Integer.toString((int) rate) : Float.toString(rate)) + "×";
    }

    private void bindVideoGestures() {
        GestureDetector gestures = new GestureDetector(activity, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent event) {
                video.performClick();
                setControlsVisible(!controlsVisible);
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent event) {
                if (player.getPlayerError() == null) togglePlayback();
                return true;
            }
            @Override public void onLongPress(MotionEvent event) {
                float x = event.getX() / Math.max(1, video.getWidth());
                if (beforeBoost == null && player.isPlaying() && (x <= .25f || x >= .75f)) {
                    beforeBoost = player.getPlaybackParameters();
                    player.setPlaybackSpeed(2);
                    boost.setVisibility(View.VISIBLE);
                }
            }
        });
        video.setOnTouchListener((view, event) -> {
            gestures.onTouchEvent(event);
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) endBoost();
            return true;
        });
    }

    private void endBoost() {
        if (beforeBoost == null) return;
        player.setPlaybackParameters(beforeBoost);
        beforeBoost = null;
        boost.setVisibility(View.GONE);
    }

    private void tapRecordingVideo(View ignored) {
        setControlsVisible(!player.isPlaying() || !controlsVisible);
        scheduleRecordingControls();
    }

    private void scheduleRecordingControls() {
        if (!embedded) return;
        root.removeCallbacks(hideRecordingControls);
        if (visual && controlsVisible && player.isPlaying() && !seekDragging) {
            root.postDelayed(hideRecordingControls, 2800);
        }
    }

    private void setRecordingGlyph(Button button, int kind) {
        int color = visual ? Color.WHITE : 0xff181818;
        int seconds = visual ? 10 : 15;
        if (button.getForeground() instanceof RecordingGlyph existing &&
                existing.kind == kind && existing.color == color && existing.seconds == seconds) return;
        button.setText("");
        button.setForeground(new RecordingGlyph(kind, color, seconds, dp(kind >= 2 && kind <= 3 ? 32 : 26)));
    }

    private static final class RecordingGlyph extends Drawable {
        private final int kind, color, seconds, size;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path shape = new Path();
        RecordingGlyph(int kind, int color, int seconds, int size) {
            this.kind = kind; this.color = color; this.seconds = seconds; this.size = size;
            paint.setColor(color);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }
        @Override public void draw(Canvas canvas) {
            Rect bounds = getBounds();
            canvas.save();
            canvas.translate(bounds.exactCenterX() - size / 2f, bounds.exactCenterY() - size / 2f);
            canvas.scale(size / 32f, size / 32f);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(2.4f);
            shape.reset();
            if (kind <= 1) {
                canvas.save();
                if (kind == 0) { canvas.translate(32, 0); canvas.scale(-1, 1); }
                canvas.drawArc(5, 5, 27, 27, -48, 318, false, paint);
                shape.moveTo(16, 1.5f); shape.lineTo(21, 5); shape.lineTo(16, 8.5f);
                canvas.drawPath(shape, paint);
                canvas.restore();
                paint.setStyle(Paint.Style.FILL);
                paint.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
                paint.setTextAlign(Paint.Align.CENTER);
                paint.setTextSize(10);
                canvas.drawText(Integer.toString(seconds), 16, 21, paint);
            } else if (kind == 2) {
                paint.setStyle(Paint.Style.FILL);
                shape.moveTo(9, 6); shape.quadTo(9, 3, 12, 4.5f); shape.lineTo(28, 14.5f);
                shape.quadTo(30.5f, 16, 28, 17.5f); shape.lineTo(12, 27.5f);
                shape.quadTo(9, 29, 9, 26); shape.close();
                canvas.drawPath(shape, paint);
            } else if (kind == 3) {
                paint.setStrokeWidth(5);
                canvas.drawLine(11, 7, 11, 25, paint);
                canvas.drawLine(21, 7, 21, 25, paint);
            } else {
                shape.moveTo(5, 12); shape.lineTo(5, 5); shape.lineTo(12, 5);
                shape.moveTo(20, 5); shape.lineTo(27, 5); shape.lineTo(27, 12);
                shape.moveTo(27, 20); shape.lineTo(27, 27); shape.lineTo(20, 27);
                shape.moveTo(12, 27); shape.lineTo(5, 27); shape.lineTo(5, 20);
                canvas.drawPath(shape, paint);
            }
            canvas.restore();
        }
        @Override public void setAlpha(int alpha) { paint.setAlpha(alpha); invalidateSelf(); }
        @Override public void setColorFilter(ColorFilter filter) { paint.setColorFilter(filter); invalidateSelf(); }
        @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
    }

    private void styleRecordingButton(Button button) {
        if (!visual) {
            button.setBackgroundColor(Color.TRANSPARENT);
            button.setTextColor(0xff272923);
            return;
        }
        GradientDrawable background = new GradientDrawable();
        background.setCornerRadius(dp(32));
        background.setStroke(dp(1), 0x55ffffff);
        background.setColor(0xaa252a33);
        button.setBackgroundTintList(null);
        button.setBackground(background);
        button.setTextColor(Color.WHITE);
        button.setMinWidth(dp(46));
        button.setMinimumWidth(dp(46));
    }

    private void setControlsVisible(boolean visible) {
        controlsVisible = visible || !visual || error.getVisibility() == View.VISIBLE;
        int visibility = controlsVisible ? View.VISIBLE : View.GONE;
        header.setVisibility(embedded ? View.GONE : visibility);
        controls.setVisibility(visibility);
        if (embedded) {
            recordingTransport.setVisibility(visibility);
            fullscreen.setVisibility(visual ? visibility : View.GONE);
        }
        if (!controlsVisible) enhancement.setVisibility(View.GONE);
    }

    private void toggleFullscreen() {
        expanded = !expanded;
        resize.setVisibility(visual && !embedded && !expanded ? View.VISIBLE : View.GONE);
        fullscreen.setContentDescription(expanded ? label("exitFullscreen", "Exit full screen") : label("fullscreen", "Full screen"));
        video.setResizeMode(expanded || embedded ? androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT
            : androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
        Window window = dialog.getWindow();
        if (window != null) {
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
            if (expanded) {
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(window.getDecorView());
                barsToRestore = 0;
                for (int type : new int[]{WindowInsetsCompat.Type.statusBars(), WindowInsetsCompat.Type.navigationBars()}) {
                    if (insets == null || insets.isVisible(type)) barsToRestore |= type;
                }
                bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                bars.hide(WindowInsetsCompat.Type.systemBars());
            } else if (barsToRestore != 0) {
                bars.show(barsToRestore);
            }
            WindowCompat.setDecorFitsSystemWindows(window, !expanded);
        }
        if (embedded && !expanded && !embeddedVisible) {
            dialog.hide();
            player.pause();
        } else {
            layout();
        }
    }

    void place(JSObject box, int webWidth) {
        double viewport = box.optDouble("viewport", 0);
        if (viewport <= 0 || webWidth <= 0) return;
        selectedOnBoard = box.optBoolean("selected", false);
        cssScale = (float) (webWidth / viewport);
        left = (int) Math.round(box.optDouble("x") * cssScale);
        top = (int) Math.round(box.optDouble("y") * cssScale);
        width = (int) Math.round(box.optDouble("width") * cssScale);
        height = (int) Math.round(box.optDouble("height") * cssScale);
        boolean visible = width > 0 && height > 0 && left < board.getWidth() && top < board.getHeight()
            && left + width > 0 && top + height > 0;
        embeddedVisible = visible;
        if (!visible && !expanded) {
            dialog.hide();
            player.pause();
            return;
        }
        if (!dialog.isShowing()) dialog.show();
        layout();
    }

    private void layout() {
        Window window = dialog.getWindow();
        if (window == null) return;
        int maxWidth = Math.max(dp(240), board.getWidth());
        int maxHeight = Math.max(dp(180), board.getHeight());
        if (width == 0 && !embedded) {
            width = Math.min(dp(620), maxWidth - dp(16));
            height = Math.min(dp(370), maxHeight - dp(16));
            left = (maxWidth - width) / 2;
            top = dp(8);
        }
        width = Math.min(Math.max(visual || selectedOnBoard || embedded ? 1 : dp(232), width), maxWidth);
        height = Math.min(Math.max(visual || selectedOnBoard || embedded ? 1 : dp(168), height), maxHeight);
        // An audio-only object wraps its controls. The controls are its entire body.

        WindowManager.LayoutParams attributes = window.getAttributes();
        // The board owns the entire drag, including its selected outline. A
        // separate playback window must let that gesture reach the editor.
        if (selectedOnBoard && !expanded) attributes.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        else attributes.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        attributes.x = expanded ? 0 : left;
        attributes.y = expanded ? 0 : top;
        attributes.width = expanded ? ViewGroup.LayoutParams.MATCH_PARENT : width;
        attributes.height = expanded ? ViewGroup.LayoutParams.MATCH_PARENT
            : visual || selectedOnBoard || embedded ? height : ViewGroup.LayoutParams.WRAP_CONTENT;
        window.setAttributes(attributes);
    }

    private void resizeVideo(int target, float ratio) {
        int availableWidth = Math.max(1, board.getWidth() - left);
        int availableHeight = Math.max(1, board.getHeight() - top);
        int maximum = Math.max(1, Math.min(availableWidth, Math.round(availableHeight * ratio)));
        width = Math.max(Math.min(dp(140), maximum), Math.min(target, maximum));
        height = Math.max(1, Math.round(width / ratio));
        layout();
    }

    private void commitVideoSize(int beforeWidth, int beforeHeight) {
        if (width == beforeWidth && height == beforeHeight) return;
        movedWindow.accept(new JSObject().put("dw", (width - beforeWidth) / cssScale)
            .put("dh", (height - beforeHeight) / cssScale));
    }

    private void cycleVideoSize() {
        if (expanded || width <= 0 || height <= 0) return;
        int beforeWidth = width, beforeHeight = height;
        float ratio = (float) width / height;
        int room = Math.min(board.getWidth() - left, Math.round((board.getHeight() - top) * ratio));
        resizeVideo(Math.round(room * (width > room * .65f ? .45f : .9f)), ratio);
        commitVideoSize(beforeWidth, beforeHeight);
    }

    private View.OnTouchListener videoResize() {
        return new View.OnTouchListener() {
            private float x, y, ratio;
            private int beforeWidth, beforeHeight;
            private boolean moved;

            @Override public boolean onTouch(View view, MotionEvent event) {
                if (expanded) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        x = event.getRawX();
                        y = event.getRawY();
                        beforeWidth = width;
                        beforeHeight = height;
                        ratio = (float) width / Math.max(1, height);
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                    case MotionEvent.ACTION_UP:
                        float dx = event.getRawX() - x;
                        float dy = event.getRawY() - y;
                        moved |= Math.hypot(dx, dy) > dp(4);
                        if (moved) {
                            resizeVideo(beforeWidth + Math.round((dx + dy / ratio) / (1 + 1 / (ratio * ratio))), ratio);
                        }
                        if (event.getActionMasked() == MotionEvent.ACTION_UP) {
                            if (moved) commitVideoSize(beforeWidth, beforeHeight);
                            else view.performClick();
                        }
                        return true;
                    case MotionEvent.ACTION_CANCEL:
                        width = beforeWidth;
                        height = beforeHeight;
                        layout();
                        return true;
                    default: return true;
                }
            }
        };
    }

    private View.OnTouchListener windowDrag() {
        return new View.OnTouchListener() {
            private float x;
            private float y;
            private int startLeft;
            private int startTop;
            private boolean moved;

            @Override public boolean onTouch(View view, MotionEvent event) {
                if (expanded) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        x = event.getRawX(); y = event.getRawY();
                        startLeft = left; startTop = top;
                        moved = false;
                        view.getParent().requestDisallowInterceptTouchEvent(true);
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - x);
                        int dy = Math.round(event.getRawY() - y);
                        moved = moved || Math.abs(dx) > dp(4) || Math.abs(dy) > dp(4);
                        if (moved) {
                            left = Math.max(0, Math.min(startLeft + dx, board.getWidth() - width));
                            top = Math.max(0, Math.min(startTop + dy, board.getHeight() - root.getHeight()));
                            layout();
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (moved) {
                            movedWindow.accept(new JSObject().put("dx", (left - startLeft) / cssScale)
                                .put("dy", (top - startTop) / cssScale));
                        } else view.performClick();
                        return true;
                    case MotionEvent.ACTION_CANCEL:
                        return true;
                    default: return true;
                }
            }
        };
    }

    private String label(String key, String fallback) { return labels.optString(key, fallback); }
    private int dp(int value) { return Math.round(value * activity.getResources().getDisplayMetrics().density); }

    private LinearLayout row() {
        LinearLayout row = new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        return row;
    }

    private LinearLayout column() {
        LinearLayout column = new LinearLayout(activity);
        column.setOrientation(LinearLayout.VERTICAL);
        return column;
    }

    private TextView text() {
        TextView view = new TextView(activity);
        view.setTextColor(embedded ? 0xff222622 : Color.WHITE);
        view.setTextSize(14);
        return view;
    }

    private Button button(String text, String description, Runnable action) {
        Button button = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        button.setText(text);
        button.setTextColor(embedded ? 0xff222622 : Color.WHITE);
        button.setTextSize(14);
        button.setAllCaps(false);
        button.setMinWidth(dp(42));
        button.setMinimumWidth(dp(42));
        button.setMinimumHeight(dp(44));
        button.setPadding(dp(8), 0, dp(8), 0);
        button.setContentDescription(description);
        button.setOnClickListener(view -> {
            action.run();
        });
        return button;
    }
}
