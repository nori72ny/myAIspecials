package com.google.android.datatransport;

/**
 * Local no-network stand-ins for the MediaPipe Tasks metrics
 * transport (model-bundling slice, 2026-12-23).
 *
 * Why these classes exist: MediaPipe Tasks (tasks-core) reports
 * performance/utilisation metrics to Google through
 * com.google.android.datatransport (official MediaPipe Tasks Privacy
 * Notice). That transport's AARs declare INTERNET and
 * ACCESS_NETWORK_STATE, which this app must never hold: the injector
 * is no-INTERNET by design and the permission gate enforces an exact
 * allowlist on the merged manifest.
 *
 * So build.gradle.kts EXCLUDES all three datatransport artifacts and
 * these same-name stand-ins satisfy the only referencing class
 * (com.google.mediapipe.tasks.core.logging.RemoteLoggingClient,
 * verified by constant-pool audit of tasks-core 1.5.0: Encoding.of,
 * Event.ofData, Transport.send, TransportFactory.getTransport,
 * TransportRuntime.initialize/getInstance/newFactory,
 * CCTDestination.INSTANCE, Transformer SAM "apply").
 *
 * Behaviour: metrics events are counted in-process and dropped.
 * Nothing is stored, logged with payload, or sent anywhere; there is
 * no network code in this package. Event payloads are never retained.
 * If a future tasks-core version references more of this API, the
 * build/runtime will fail loudly (missing class/method) instead of
 * silently regaining a network path; re-audit before widening.
 *
 * This file only documents the design; the stand-in types live in
 * their own files next to it.
 */
final class NoNetworkTransport {
    private NoNetworkTransport() {
    }
}
