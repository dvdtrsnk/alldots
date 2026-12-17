package cz.alldots.app.presentation

sealed interface HabitsEffect {
    /** Shows the task [itemId], the open occurrence of a habit. */
    data class ShowTask(val itemId: String) : HabitsEffect
}
