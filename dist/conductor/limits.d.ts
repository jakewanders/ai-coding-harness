/** Retry caps. Kept free of imports: the store's claim checks read them too, and must not load the stage registry. */
export declare const MAX_REVIEW_CYCLES = 4;
export declare const MAX_BUILD_FAILURES = 2;
export declare const MAX_OTHER_FAILURES = 1;
