# JARVIS Step2（未配線・既定OFF）

実ストア契約・相棒接続検知・停止ack記録の取り込み候補。
本番経路へは未接続で、既定では使われません。配線は別PRで、
実機・実音声・外部再検査を通してから有効化します。

- `gateStore.ts`: AtomicBackend CAS・HMAC封印・ScreenPress発行器・SafetyGate
- `presence.ts`: 相棒接続検知（hello/beat/ack、TTL、受領証単回使用）
- `ackSources.ts`: 停止ack記録（多タブCAS再読み込み・再試行）
