// What the extension keeps on the student's machine, written once.
//
// `chrome.storage.local` is a bag of keys with no shape of its own: every read of it was, until
// here, a guess that nothing checked. This file is that shape, and it is the only description of
// it there is — `background.js` writes it, `popup.js`, `options.js` and `content.js` read it.
//
// It is not shipped: a package is `src/` plus the licence, and this file sits outside it. It is
// read by the type checker alone (`npm run lint:types`), which is also why it is the one `.ts`
// in an agent that has no TypeScript in it.

/** The Certimens account, and how to reach its engine. Written at pairing, cleared at logout. */
interface CertimensConfig {
    engineUrl: string;
    email: string;
    /** Computed by the engine; falls back to the e-mail when the account has no name. */
    displayName: string;
    /** API token obtained by pairing, kept in place of a password — none is ever asked for. */
    token: string;
    /** Its id: its end date is read by it, and an older engine revokes it by it. */
    tokenId: string;
    /** The account's id, '' from an engine that does not give it: tells two accounts apart. */
    accountId?: string;
    /** When this account's session began here (wall clock ms): a window begun before is not its own. */
    accountSince?: number;
    /** The account's own language, read from GET /api/auth/me at pairing. */
    language: string;
    /**
     * When the token expires, as an ISO string — the `expires_at` GET /api/auth/tokens gives
     * for `tokenId` — or '' when it does not expire. **Absent** on an install paired before it
     * was kept, which is what tells the worker to read the list once more. Not a credential.
     */
    tokenExpiresAt?: string;
    /**
     * The account is exempt from measurement (`measurement_exempt` of GET /api/auth/me),
     * refreshed by every read of `me`: while true, no window is queued.
     */
    exempt?: boolean;
}

/** A device-authorization exchange in progress (RFC 8628). Cleared on success or failure. */
interface CertimensPairing {
    deviceCode?: string;
    userCode?: string;
    verificationUri?: string;
    /** The API token, between the poll that returned it and the two calls that adopt it. */
    token?: string;
    expiresAt?: number;
    /** Its id and the account's, '' when the engine did not give them with the token. */
    tokenId?: string;
    userId?: string;
    /** The instant a 429's Retry-After asked the poll to wait until (wall clock ms). */
    retryAt?: number;
    engineUrl: string;
    [key: string]: unknown;
}

/** Where the last send got to. `state` is what the badge and the windows read. */
interface CertimensStatus {
    state?: string;
    at?: string;
    /** On a failure: whether the engine answered at all. Only an outage stamps a window `offline`. */
    reached?: boolean;
    /**
     * On a 429 or a 503 that carried a readable Retry-After: the instant (wall clock ms) before
     * which the queue is not tried again, except by "send now". Bounded when written and when
     * read (RETRY_AFTER_MAX_MS); replaced with the status at the next attempt.
     */
    retryAt?: number;
    [key: string]: unknown;
}

interface CertimensStored {
    config?: Partial<CertimensConfig>;
    /** Document id in the editor → document id on the engine. */
    engineIds?: Record<string, string>;
    /** Title last seen in the editor, and title last sent to the engine. */
    titles?: Record<string, string>;
    syncedTitles?: Record<string, string>;
    /**
     * Measurement windows waiting to be sent, each `{documentId, documentName, session, window,
     * offline?}` with `window` in the shape the engine reads. Bounded (MAX_QUEUE). An entry in
     * any other shape is dropped when the queue drains.
     */
    queue?: any[];
    /**
     * How many windows at the head of `queue` have already reached the engine. Moving a number
     * between two sends is what keeps a window from ever being pushed twice without rewriting
     * the whole queue to say so; the array is compacted when a measurement is queued and when a
     * drain empties it.
     */
    queueSent?: number;
    /**
     * The documents the engine refuses to create → when to ask again (wall clock ms), and its
     * reason. Their windows wait at the tail of `queue`; an entry goes with the last of them.
     */
    setAside?: Record<string, { until: number; message: string }>;
    /**
     * The documents their author closed → the engine document that was closed. No window is
     * queued for them. An entry goes when that engine document is found deleted.
     */
    closed?: Record<string, string>;
    status?: CertimensStatus;
    /**
     * What the student's school proposes to measure, as read from the engine, with the moment
     * it was read. It proposes and never grants: each address still goes through the browser's
     * own permission dialog, from the options page. Absent until the first read, and kept when
     * a read fails — a school's addresses must not leave the page because the network did.
     */
    proposedSites?: { sites: string[]; at: number };
    /** Measurement suspended by the student. Global to the agent, not per document. */
    paused?: boolean;
    /**
     * Whether a session is open. Not a credential and never one: it says that a token exists,
     * not whose, which is all a content script needs to know whether what it is about to count
     * belongs to anybody. Written at pairing and at logout, read in every measured page.
     */
    signedIn?: boolean;
    /**
     * Raised by one each time an account's session ends here, by a sign-out or by another account
     * pairing in its place. A number and nothing else: a measured page compares it with the one
     * it started under, and drops what it holds when they differ. Absent is zero.
     */
    accountEpoch?: number;
    /**
     * The version the student was last shown. Absent means a fresh install, never an old one:
     * the notice is skipped and the key written, so the first "Certimens has been updated" is
     * the one after the next update (pages.js, showUpdateIfNew).
     */
    seenVersion?: string;
    pairing?: CertimensPairing | null;
    /** Match patterns of the sites the student declared they write on. */
    sites?: string[];
    debug?: boolean;
    debugLog?: any[];
    /**
     * What the agent counts about itself (background.js, SELF-TELEMETRY): a word of
     * TELEMETRY_EVENTS → how many times, capped at TELEMETRY_MAX_COUNT. Never text. Not account
     * state: signing out keeps it.
     */
    telemetry?: Record<string, number>;
    /**
     * Where the extension's own code broke (background.js, `countRuntimeError`): at most
     * TELEMETRY_MAX_FAULTS distinct faults, each a type, the extension's own frames as
     * `function@file.js:line:column` and a count. Never a message. Sent and forgotten with the
     * counters.
     */
    telemetryFaults?: { type: string, frames: string[], count: number }[];
    /** When the counters were last sent (or tried), so they leave at most every TELEMETRY_FLUSH_MS. */
    telemetryAt?: number;
}

/** `chrome.storage.session`: what must not survive the browser. */
interface CertimensSession {
    /** Documents the popup has already offered to track, so it offers once per session. */
    prompted?: string[];
    /** The browser refused to write the last measurement; cleared by the next write that passes. */
    storageFailed?: boolean;
    /** The token the last pairing replaced could not be revoked: said once, by the next window. */
    tokenLeft?: boolean;
    /** `started` has been counted for this run of the extension (background.js, noteStarted). */
    telemetryStarted?: boolean;
    /**
     * This machine's clock minus the engine's, in milliseconds, read off the `Date` of the last
     * engine answer since the counters last left (background.js, `noteEngineClock`). Taken away
     * when the counters are due: an answer is read once.
     */
    engineClock?: number;
}
