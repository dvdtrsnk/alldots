package cz.alldots.app.presentation

sealed interface HabitsEffect {
    /** Shows the task [itemId], the open occurrence of a habit. */
    data class ShowTask(val itemId: String, val spaceId: String? = null) : HabitsEffect

    /** The Habits app module was switched off, so the screen ends. */
    data object Close : HabitsEffect
}
