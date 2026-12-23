package com.google.android.datatransport;

/** No-network stand-in; see NoNetworkTransport.java. */
public interface TransportFactory {
    <T> Transport<T> getTransport(
            String name,
            Class<T> payloadType,
            Encoding encoding,
            Transformer<T, byte[]> transformer);
}
