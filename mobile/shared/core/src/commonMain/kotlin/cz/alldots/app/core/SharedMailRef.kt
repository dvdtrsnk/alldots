package cz.alldots.app.core

/** A message of a shared project's mail: what a draft in the person's own account answers. */
data class SharedMailRef(val spaceId: String, val emailId: String)
