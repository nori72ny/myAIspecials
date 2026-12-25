package com.google.android.datatransport;

/** No-network stand-in; send() drops the event in-process. */
public interface Transport<T> {
    void send(Event<T> event);
}
