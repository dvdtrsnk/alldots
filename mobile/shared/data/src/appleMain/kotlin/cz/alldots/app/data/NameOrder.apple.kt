package cz.alldots.app.data

import platform.Foundation.NSString
import platform.Foundation.localizedStandardCompare

@Suppress("CAST_NEVER_SUCCEEDS") // A Kotlin string is an NSString in Objective-C.
internal actual fun compareNames(first: String, second: String): Int =
    (first as NSString).localizedStandardCompare(second).toInt()
