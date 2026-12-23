package com.google.android.datatransport.runtime;

import android.content.Context;

import com.google.android.datatransport.Encoding;
import com.google.android.datatransport.Event;
import com.google.android.datatransport.Transport;
import com.google.android.datatransport.TransportFactory;
import com.google.android.datatransport.Transformer;

import java.util.concurrent.atomic.AtomicLong;

/**
 * No-network stand-in for the datatransport runtime.
 * initialize() stores nothing (not even the Context); every metric
 * event handed to a transport from newFactory() is counted and
 * dropped in-process. No storage, no scheduling, no network.
 */
public final class TransportRuntime {
    private static final TransportRuntime INSTANCE = new TransportRuntime();
    private static final AtomicLong DROPPED_EVENTS = new AtomicLong(0);

    private TransportRuntime() {
    }

    public static void initialize(Context context) {
        // Deliberately inert: no context retention, no init work.
    }

    public static TransportRuntime getInstance() {
        return INSTANCE;
    }

    public TransportFactory newFactory(Destination destination) {
        return new TransportFactory() {
            @Override
            public <T> Transport<T> getTransport(
                    String name,
                    Class<T> payloadType,
                    Encoding encoding,
                    Transformer<T, byte[]> transformer) {
                return new Transport<T>() {
                    @Override
                    public void send(Event<T> event) {
                        DROPPED_EVENTS.incrementAndGet();
                    }
                };
            }
        };
    }

    /** Count of dropped metrics events (diagnostics/tests only). */
    public static long droppedEventCount() {
        return DROPPED_EVENTS.get();
    }
}
