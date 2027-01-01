package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession

/** A device somebody is signed in on, at a server that does not answer. */
internal fun signedIn() = InMemorySessionStorage().apply { save(StoredSession("http://127.0.0.1:9", "token")) }
