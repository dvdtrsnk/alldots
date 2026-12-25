package cz.alldots.app.domain

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * Marks a coroutine whose reads go on to the tenant an item moved to: a read the server answers "moved" is sent once
 * more there, so a step that was bound to the old place still reads its item.
 */
object FollowsMovedItems : AbstractCoroutineContextElement(FollowsMovedItemsKey)

/** The key of [FollowsMovedItems]. */
object FollowsMovedItemsKey : CoroutineContext.Key<FollowsMovedItems>
