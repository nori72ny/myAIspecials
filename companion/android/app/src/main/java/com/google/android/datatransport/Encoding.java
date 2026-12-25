package com.google.android.datatransport;

/** No-network stand-in; see NoNetworkTransport.java. */
public final class Encoding {
    private final String name;

    private Encoding(String name) {
        this.name = name;
    }

    public static Encoding of(String name) {
        return new Encoding(name == null ? "" : name);
    }

    public String getName() {
        return name;
    }
}
