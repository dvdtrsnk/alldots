package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxCreatedValue
import cz.alldots.app.domain.InboxFieldKeys
import cz.alldots.app.domain.InboxSpaceFit

/** What the members of a space will read of the card that its editor, showing [groups], does not say. */
internal fun InboxSpaceFit.sharedBeside(groups: List<InboxGroupState>): InboxSharedContent? {
    val shown = shownKeys(groups)
    val (own, others) = created.partition { it.primary }
    val values = own.flatMap { it.values }.filterNot { it.key in shown }
    val items = others.map { item -> item to item.values.filterNot { it.key == InboxFieldKeys.NAME } }
    val content = InboxSharedContent(
        values = values.mapNotNull { it.toState() },
        items = items.map { (item, rest) ->
            InboxSharedItem(item.name, item.databaseName, rest.mapNotNull { it.toState() })
        },
        hasUnnamed = (values + items.flatMap { it.second }).any { it.label == null },
    )
    return content.takeIf { it.values.isNotEmpty() || it.items.isNotEmpty() || it.hasUnnamed }
}

/** The properties whose value the editor shows; the start is one while the field of the day shows a time. */
private fun shownKeys(groups: List<InboxGroupState>): Set<String> {
    val fields = groups.flatMap { it.fields }
    val showsStart = fields.any { it.key == InboxFieldKeys.DATE && it.showTime && it.time != null }
    return fields.map { it.key }.toSet() + setOfNotNull(InboxFieldKeys.TIME_FROM.takeIf { showsStart })
}

private val InboxCreatedValue.label: String? get() = property?.name?.takeIf { it.isNotEmpty() }

/** `null` for a value whose property has no name. */
private fun InboxCreatedValue.toState(): InboxSharedValue? {
    val named = property ?: return null
    return label?.let { InboxSharedValue(key, it, contentOf(named, value)) }
}
