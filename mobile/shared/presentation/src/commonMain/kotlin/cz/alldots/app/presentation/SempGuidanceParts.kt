package cz.alldots.app.presentation

import cz.alldots.app.domain.SempGuidance

internal fun SempGuidance.toSections() = SempSections(purpose, allowed, notAllowed, general)

internal fun SempGuidance.with(section: SempSection, text: String): SempGuidance = when (section) {
    SempSection.PURPOSE -> copy(purpose = text)
    SempSection.ALLOWED -> copy(allowed = text)
    SempSection.NOT_ALLOWED -> copy(notAllowed = text)
    SempSection.GENERAL -> copy(general = text)
}

internal fun SempGuidance.text(section: SempSection): String = when (section) {
    SempSection.PURPOSE -> purpose
    SempSection.ALLOWED -> allowed
    SempSection.NOT_ALLOWED -> notAllowed
    SempSection.GENERAL -> general
}

/** The parts that differ from [base]. */
internal fun SempGuidance.changesFrom(base: SempGuidance): Map<SempSection, String> =
    SempSection.entries.filter { text(it) != base.text(it) }.associateWith { text(it) }
