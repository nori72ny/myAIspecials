package com.google.android.datatransport;

/** No-network stand-in; SAM name "apply" matches tasks-core linkage. */
public interface Transformer<T, U> {
    U apply(T input);
}
