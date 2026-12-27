package cz.alldots.app.core

/**
 * What a shared project says of its copy of a person's health record, of a file or subpage of it included: nobody can
 * change it. [mine] is the reader's own record, whose original they edit; [canRemove] may take it out of the project.
 */
data class SharedRecord(val userId: String, val displayName: String?, val mine: Boolean, val canRemove: Boolean)
