package cz.alldots.app.data

/** The order of two names as the device's language sorts them. */
internal expect fun compareNames(first: String, second: String): Int
