package cz.alldots.app.core

/**
 * Why a project cannot be put under another: it would be its own parent ([OWN_PARENT]), one of the two is a project a
 * module keeps for itself ([SYSTEM_NOT_NESTABLE]), the new parent lies below it ([CYCLE]), or the tree would grow
 * deeper than ten levels ([DEPTH_EXCEEDED]). The server's guard refuses each of them with the same reason, and the app
 * refuses the ones it can see before it asks. The name of the first is not `SELF`, which Swift reads as a metatype
 * (`ProjectTreeRefusal.self`).
 */
enum class ProjectTreeRefusal { OWN_PARENT, SYSTEM_NOT_NESTABLE, CYCLE, DEPTH_EXCEEDED }
