package jp.origin.jarvisbridge

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.util.UUID

/**
 * Bridge setup screen. Sends only the three protocol-v1 commands to the
 * injector via an explicit, signature-permission-gated intent.
 * "start" opens the injector's confirmation screen; it cannot arm the
 * injector by itself. ORIGIN link is not wired (OriginLink fail-closed).
 * UNVERIFIED on a real device until both APKs are built and installed
 * (injector first, same signing key).
 */
class MainActivity : Activity() {
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        layout.addView(TextView(this).apply {
            text = "ORIGIN JARVIS橋渡し\n" +
                "このアプリは画面もカメラも見ません。" +
                "操作する側（注入アプリ）とは分離されています。\n" +
                "ORIGINとの接続はまだ配線されていません（送信は無効）。"
        })
        status = TextView(this)
        layout.addView(status)
        layout.addView(Button(this).apply {
            text = "注入アプリの開始確認を開く"
            setOnClickListener { send(BridgeProtocol.CMD_START) }
        })
        layout.addView(Button(this).apply {
            text = "注入アプリを停止する"
            setOnClickListener { send(BridgeProtocol.CMD_STOP) }
        })
        layout.addView(Button(this).apply {
            text = "注入アプリの状態を開く"
            setOnClickListener { send(BridgeProtocol.CMD_STATUS) }
        })
        setContentView(layout)
        status.text = "ORIGIN接続: 未配線（${OriginLink.state()}）"
    }

    private fun send(command: String) {
        val intent = Intent().apply {
            component = ComponentName(
                BridgeProtocol.INJECTOR_PACKAGE,
                BridgeProtocol.COMMAND_ACTIVITY)
            putExtra(BridgeProtocol.EXTRA_COMMAND, command)
            putExtra(BridgeProtocol.EXTRA_VERSION, BridgeProtocol.VERSION)
            putExtra(BridgeProtocol.EXTRA_REQUEST_ID, UUID.randomUUID().toString())
        }
        status.text = try {
            startActivity(intent)
            "送信しました: $command（開始は注入アプリ側の確認が必要です）"
        } catch (e: Exception) {
            "注入アプリを開けませんでした。先に注入アプリを入れてください: ${e.message}"
        }
    }
}
