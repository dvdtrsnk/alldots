package cz.alldots.app.core

/** Why an item cannot be moved to a project of another tenant. */
enum class ItemMoveRefusal { NOT_FOUND, READ_ONLY, OWNER_REQUIRED, PROJECT_SHARED, TRANSFER_RUNNING }

/** What a move means for the people who see the item: others start to see it, stop to, or are other ones. */
enum class ItemMoveAudience { OTHERS_SEE, OTHERS_LOSE, OTHERS_CHANGE }
