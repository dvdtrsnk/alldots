package cz.alldots.app.presentation

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory

/** The members of [FakeSpaces]: Jana (u1) owns the space, u2 has no name, Eva (u3), and Karel (u4) who left. */
val JANA = MemberView("u1", "Jana", former = false)
val UNNAMED = MemberView("u2", "u2@example.com", former = false)
val EVA_MEMBER = MemberView("u3", "Eva", former = false)
val KAREL_FORMER = MemberView("u4", "Karel", former = true)

/** The directory of the space [FAMILY] as [FakeSpaces] holds it, with [me] signed in. */
fun directoryOf(spaces: FakeSpaces = FakeSpaces(), me: String? = "u1") = SpaceDirectory(FAMILY.id, spaces) { me }

fun accessAs(role: SpaceRole) = SpaceAccess { role }

private val assigneesProperty = CollectionProperty(
    "id-assignees", "assignees", "Assignees", PropertyKind.MEMBER, emptyList(), null,
    system = false, filterable = true,
)

/** The Projects database of a space, with a member property. */
val memberProjectsDb = projectsDb.copy(properties = projectsDb.properties + assigneesProperty)

val memberSchema = CollectionSchema("2026-10-16", listOf(memberProjectsDb, peopleDb, filesDb))

/** A project holding [assignees] in its member property, created by [createdBy] and last changed by [editedBy]. */
fun memberProject(
    assignees: List<String>? = null,
    createdBy: String? = null,
    editedBy: String? = null,
): CollectionItem = projectItem(
    "p1",
    "Alpha",
    extra = assignees?.let { mapOf("assignees" to FieldValue.Members(it)) }.orEmpty(),
).copy(createdBy = createdBy, lastEditedBy = editedBy)
