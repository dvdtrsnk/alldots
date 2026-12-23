package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCreatedItem
import cz.alldots.app.domain.InboxCreatedValue
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceFit
import cz.alldots.app.domain.InboxSpaces
import cz.alldots.app.domain.InboxStack
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlin.test.assertEquals

/** An Inbox whose top card may go into a space, over scripted spaces, projects and decisions. */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class InboxSpaceFixture : MainDispatcherTest() {
    internal val FIT = InboxSpaceFit(listOf("People", null))
    internal val HOME = InboxSpaceTarget("s1", "Rodina", GARDEN)
    internal val OFFLINE = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    internal val CONFIRM_A = "confirm a v0 s1/p1"

    internal fun card(id: String = "a", fit: InboxSpaceFit? = FIT) = inboxTaskCard(id).copy(space = fit)

    /** A value the schema names [label], or does not know without one. */
    internal fun created(
        key: String,
        value: FieldValue?,
        label: String? = null,
        kind: PropertyKind = PropertyKind.TEXT,
        options: List<PropertyOption> = emptyList(),
    ) = InboxCreatedValue(
        key,
        label?.let { CollectionProperty(key, key, it, kind, options, null, system = false, filterable = false) },
        value,
    )

    /** A fit under which a card creates its own item with [own] values, and the [others]. */
    internal fun fitCreating(own: List<InboxCreatedValue>, vararg others: InboxCreatedItem) =
        InboxSpaceFit(emptyList(), listOf(InboxCreatedItem(true, "Tasks", "Visit", own)) + others)

    internal fun stackOf(vararg cards: InboxCard): ScriptedStep<InboxStack> = inboxContent(*cards)

    internal fun refused(refusal: InboxSpaceRefusal) =
        RepositoryResult.Content(InboxSpaceConfirmation.Refused(refusal))

    internal fun InboxViewModel.top() = state.value.cards.first()

    internal fun InboxViewModel.target() = top().destination?.target

    internal fun InboxViewModel.shared() = top().destination?.shared

    internal fun InboxViewModel.ids() = state.value.cards.map { it.id }

    internal fun InboxViewModel.fields() = top().groups.flatMap { it.fields }.map { it.key }

    internal val spaces = FakeSpaces()
    internal val catalogs = FakeSpaceCatalogs()
    internal val decisions = ScriptedInboxSpaceDecisions()
    internal val lost = MutableSharedFlow<String>()
    internal val changes = MutableSharedFlow<Unit>()

    internal fun TestScope.viewModel(inbox: ScriptedInbox): InboxViewModel = InboxViewModelFactory(
        inbox,
        inbox,
        FakeAttachmentFiles(),
        InboxSpaces(spaces, decisions, catalogs::of),
        changes,
        lost,
    ).inboxViewModel().also { runCurrent() }

    internal fun TestScope.chooseGarden(vm: InboxViewModel, cardId: String = "a") {
        vm.onAction(InboxAction.OpenDestinations(cardId))
        runCurrent()
        vm.onAction(InboxAction.PickProject(GARDEN.id))
    }

    /** An open Inbox over [inbox] whose top card `a` goes to [GARDEN]. */
    internal fun TestScope.headedForGarden(inbox: ScriptedInbox): InboxViewModel = viewModel(inbox).also {
        chooseGarden(it)
        assertEquals(HOME, it.target())
    }

    internal fun TestScope.approve(vm: InboxViewModel) {
        vm.onAction(InboxAction.Approve)
        runCurrent()
    }
}
