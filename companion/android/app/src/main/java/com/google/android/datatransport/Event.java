package com.google.android.datatransport;

/**
 * No-network stand-in. The payload is deliberately NOT retained:
 * metrics data must not accumulate on device either.
 */
public final class Event<T> {
    private Event() {
    }

    public static <T> Event<T> ofData(T data) {
        // data intentionally dropped, never stored or sent.
        return new Event<>();
    }
}
