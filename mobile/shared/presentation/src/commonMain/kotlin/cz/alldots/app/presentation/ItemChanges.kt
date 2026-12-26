package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.TypedValue
import cz.alldots.app.domain.singleLineTitle

/** The title write for a new name; a blank name changes nothing. */
internal fun titleChange(database: CollectionDatabase?, title: String): Map<String, FieldValue?> {
    val key = database?.title?.key
    val name = singleLineTitle(title)
    return if (key == null || name.isEmpty()) emptyMap() else mapOf(key to FieldValue.Text(name))
}

/** The write of what was typed into the property [key]; a text that means no value of its kind changes nothing. */
internal fun typedChange(database: CollectionDatabase?, key: String, text: String): Map<String, FieldValue?> =
    TypedValue.read(database?.property(key)?.kind ?: PropertyKind.TEXT, text)?.let { mapOf(key to it.value) }.orEmpty()

/** The value the property [key] was shown with as [text], by its key; nothing for a text no value is shown as. */
internal fun typedValue(database: CollectionDatabase?, key: String, text: String): Map<String, FieldValue?> =
    if (key == database?.title?.key) {
        mapOf(key to text.takeIf(String::isNotEmpty)?.let(FieldValue::Text))
    } else {
        typedChange(database, key, text)
    }

/**
 * The value the person began to type over, by its property, when the edit says so: the title, or what the text they saw
 * stands for.
 */
internal fun ItemAction.Edit.typedOver(database: CollectionDatabase?): Map<String, FieldValue?> = when (this) {
    is ItemAction.Edit.Rename -> database?.title?.let { title -> shown?.let { typedValue(database, title.key, it) } }
    is ItemAction.Edit.SetText -> shown?.let { typedValue(database, propertyKey, it) }
    is ItemAction.Edit.SetNumber -> shown?.let { typedValue(database, propertyKey, it) }
    is ItemAction.Edit.SetMembers -> shown?.let { mapOf(propertyKey to memberValue(it)) }
    is ItemAction.Edit.SetChoices -> shown?.let { mapOf(propertyKey to choiceValue(it)) }
    is ItemAction.Edit.SetFlag,
    is ItemAction.Edit.ToggleChoice,
    is ItemAction.Edit.Choice,
    is ItemAction.Edit.Unlink,
    is ItemAction.Edit.Relink,
    is ItemAction.Edit.AddTarget,
    is ItemAction.Edit.RemoveTarget,
    -> null
}.orEmpty()

/** Whether the edit writes anything: a blank name and a text that is no value of its property do not. */
internal fun ItemAction.Edit.changes(database: CollectionDatabase?): Boolean = when (this) {
    is ItemAction.Edit.Rename -> titleChange(database, title).isNotEmpty()
    is ItemAction.Edit.SetText -> typedChange(database, propertyKey, text).isNotEmpty()
    is ItemAction.Edit.SetNumber,
    is ItemAction.Edit.SetFlag,
    is ItemAction.Edit.SetMembers,
    is ItemAction.Edit.SetChoices,
    is ItemAction.Edit.ToggleChoice,
    is ItemAction.Edit.Choice,
    is ItemAction.Edit.Unlink,
    is ItemAction.Edit.Relink,
    is ItemAction.Edit.AddTarget,
    is ItemAction.Edit.RemoveTarget,
    -> true
}

/**
 * The keys [property] holds in place of [held] once [added] are chosen and [removed] taken away. A select holds one
 * choice, so the last one added takes the place of the one before.
 */
internal fun changedChoices(
    property: CollectionProperty,
    held: List<String>,
    added: List<String>,
    removed: List<String>,
): List<String> =
    if (property.kind == PropertyKind.MULTI_SELECT) {
        held.filterNot { it in removed } + added.filterNot { it in held }
    } else {
        added.lastOrNull()?.let(::listOf) ?: held.filterNot { it in removed }
    }

private fun memberValue(userIds: List<String>): FieldValue? =
    userIds.ifEmpty { null }?.let { FieldValue.Members(it) }

/**
 * Whether the edit sets exactly what its picker opened with: a picker closed as it opened changes nothing, whatever
 * another member wrote meanwhile.
 */
internal fun ItemAction.Edit.leavesAsOpened(): Boolean =
    (this is ItemAction.Edit.SetMembers && shown?.toSet() == userIds.toSet()) ||
        (this is ItemAction.Edit.SetChoices && shown?.toSet() == keys.toSet())

internal fun choiceValue(keys: List<String>): FieldValue? = keys.ifEmpty { null }?.let { FieldValue.Choices(it) }

/** The keys the select or multi-select [propertyKey] holds once [key] is chosen, or taken away when it is held. */
internal fun ItemDetail.toggled(propertyKey: String, key: String): List<String>? {
    val property = database.property(propertyKey) ?: return null
    val held = (item.values[propertyKey] as? FieldValue.Choices)?.keys.orEmpty()
    return if (key in held) {
        changedChoices(property, held, added = emptyList(), removed = listOf(key))
    } else {
        changedChoices(property, held, added = listOf(key), removed = emptyList())
    }
}
