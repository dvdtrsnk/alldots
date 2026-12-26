package cz.alldots.app.data

import java.text.Collator

internal actual fun compareNames(first: String, second: String): Int =
    Collator.getInstance().compare(first, second)
