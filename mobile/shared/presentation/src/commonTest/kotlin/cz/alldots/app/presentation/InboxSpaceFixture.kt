package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxChoice
import cz.alldots.app.domain.InboxCreatedItem
import cz.alldots.app.domain.InboxCreatedValue
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceFit
import cz.alldots.app.domain.InboxSpaces
import cz.alldots.app.domain.InboxStack
import cz.alldots.app.domain.ItemTenants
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
    /** The shared option of the project field, a subproject of the shared project of [FAMILY]. */
    internal val PLOT = ProjectRef("g1", "Zahrada", spaceId = "s1")
    internal val HOME = InboxSpaceTarget("s1", "Rodina", PLOT)

    /** A personal option (the card's own project), shared ones and "none", as the server lists them. */
    internal val OPTIONS = listOf(
        InboxChoice("p1", "Project one"),
        InboxChoice("g0", "Rodina", spaceId = "s1"),
        InboxChoice("g1", "Zahrada", spaceId = "s1"),
        InboxChoice("v0", "Theirs", spaceId = "s2"),
        InboxChoice(null, "", none = true),
    )
    internal val OFFLINE = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    internal val CONFIRM_A = "confirm a v0 s1/g1"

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

    internal val projects = FakeSharedProjects(
        listOf(sharedProject(FAMILY, "g0"), sharedProject(TEAM, "v0")),
    )
    internal val tenants = ItemTenants()
    internal val decisions = ScriptedInboxSpaceDecisions()
    internal val lost = MutableSharedFlow<String>()
    internal val changes = MutableSharedFlow<Unit>()

    internal fun TestScope.viewModel(inbox: ScriptedInbox): InboxViewModel = InboxViewModelFactory(
        inbox,
        inbox,
        FakeAttachmentFiles(),
        InboxSpaces(projects, decisions, tenants),
        changes,
        lost,
    ).also { inbox.onOptions = { _, _ -> RepositoryResult.Content(OPTIONS) } }
        .inboxViewModel()
        .also { runCurrent() }

    internal fun TestScope.chooseGarden(vm: InboxViewModel, cardId: String = "a") {
        vm.onAction(InboxAction.Pick(cardId, "project", PLOT.id))
    }

    /** Takes the destination back by picking the project the card holds itself. */
    internal fun choosePersonal(vm: InboxViewModel, cardId: String = "a") {
        vm.onAction(InboxAction.Pick(cardId, "project", "p1"))
    }

    /** An open Inbox over [inbox] whose top card `a` goes to [PLOT]. */
    internal fun TestScope.headedForGarden(inbox: ScriptedInbox): InboxViewModel = viewModel(inbox).also {
        chooseGarden(it)
        assertEquals(HOME, it.target())
    }

    internal fun TestScope.approve(vm: InboxViewModel) {
        vm.onAction(InboxAction.Approve)
        runCurrent()
    }
}
