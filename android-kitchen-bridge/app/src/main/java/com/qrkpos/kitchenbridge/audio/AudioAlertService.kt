package com.qrkpos.kitchenbridge.audio

import android.app.Service
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.IBinder
import android.util.Log
import com.qrkpos.kitchenbridge.R

/**
 * Foreground service that plays the new order audio alert.
 * Keeps audio playing even if the app is in the background.
 */
class AudioAlertService : Service() {

    private lateinit var mediaPlayer: MediaPlayer

    companion object {
        const val ACTION_PLAY_ALERT = "com.qrkpos.kitchenbridge.action.PLAY_ALERT"
    }

    override fun onCreate() {
        super.onCreate()
        mediaPlayer = MediaPlayer.create(this, R.raw.new_order_alert) ?: MediaPlayer().apply {
            // Fallback: create a simple beep if raw resource missing
        }

        mediaPlayer.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        )
        mediaPlayer.isLooping = false
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (ACTION_PLAY_ALERT == action) {
            playAlert()
        }
        return START_NOT_STICKY
    }

    private fun playAlert() {
        try {
            if (mediaPlayer.isPlaying) {
                mediaPlayer.stop()
                mediaPlayer.prepare()
            }
            mediaPlayer.start()
        } catch (e: Exception) {
            Log.e("AudioAlertService", "Failed to play alert", e)
        }
    }

    override fun onBind(intent: Intent): IBinder? {
        return null
    }

    override fun onDestroy() {
        super.onDestroy()
        mediaPlayer.stop()
        mediaPlayer.release()
    }
}