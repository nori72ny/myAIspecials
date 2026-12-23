package com.google.android.datatransport.cct;

import com.google.android.datatransport.runtime.Destination;

/**
 * No-network stand-in. Upstream this names Google's CCT metrics
 * endpoint; here it is an inert token and nothing is ever sent.
 */
public final class CCTDestination implements Destination {
    public static final CCTDestination INSTANCE = new CCTDestination();

    private CCTDestination() {
    }
}
