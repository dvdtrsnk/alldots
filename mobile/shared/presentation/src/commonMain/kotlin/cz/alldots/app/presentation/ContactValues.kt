package cz.alldots.app.presentation

import cz.alldots.app.domain.ContactLines

/**
 * The addresses or numbers in [text], the value of the property [propertyKey] of a person, for a screen that shows
 * each as a link; `null` when the property holds no such list.
 */
fun contactLines(propertyKey: String, text: String): List<String>? = ContactLines.read(propertyKey, text)
