package cz.alldots.app.presentation

import cz.alldots.app.domain.TypedTime

/** The time of day a person typed as [text], `HH:mm`; `null` when the text names none. */
fun typedTime(text: String): String? = TypedTime.read(text)?.toString()
