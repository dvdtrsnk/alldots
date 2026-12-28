package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpAccountNotificationRepository
import cz.alldots.app.data.HttpAccountRepository
import cz.alldots.app.data.HttpAccountTrashRepository
import cz.alldots.app.data.HttpAccountUsageRepository
import cz.alldots.app.data.HttpAppModulesRepository
import cz.alldots.app.data.MergedTrashRepository
import cz.alldots.app.data.SharedContent
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.presentation.AccountViewModelFactory
import cz.alldots.app.presentation.AiUsageViewModel
import cz.alldots.app.presentation.AppModulesSettingsViewModel
import cz.alldots.app.presentation.DevicesViewModel
import cz.alldots.app.presentation.NotificationSettingsViewModel
import cz.alldots.app.presentation.ProfileViewModel
import cz.alldots.app.presentation.TrashViewModel
import kotlinx.coroutines.flow.Flow

/** The profile and the account screens below it; [HomeSDK.account] hands it out. */
class AccountSDK internal constructor(private val factory: AccountViewModelFactory) {

    fun profileViewModel(): ProfileViewModel = factory.profileViewModel()

    fun devicesViewModel(): DevicesViewModel = factory.devicesViewModel()

    fun notificationSettingsViewModel(): NotificationSettingsViewModel = factory.notificationSettingsViewModel()

    fun appModulesSettingsViewModel(): AppModulesSettingsViewModel = factory.appModulesSettingsViewModel()

    /** [today] is `yyyy-MM-dd`, asked whenever the screen reads a period. */
    fun aiUsageViewModel(today: () -> String): AiUsageViewModel = factory.aiUsageViewModel(today)

    fun trashViewModel(): TrashViewModel = factory.trashViewModel()

    internal companion object {
        // Composition wiring of independent dependencies.
        @Suppress("LongParameterList")
        fun create(
            api: AuthenticatedApi,
            auth: AuthRepository,
            reads: CollectionReads,
            offline: OfflineStatusSource,
            shared: SharedContent,
            sharedChanges: Flow<Unit>,
        ): AccountSDK = AccountSDK(
            AccountViewModelFactory(
                account = HttpAccountRepository(api),
                notifications = HttpAccountNotificationRepository(api),
                usage = HttpAccountUsageRepository(api),
                trash = MergedTrashRepository(HttpAccountTrashRepository(api, reads), shared),
                auth = auth,
                appModules = HttpAppModulesRepository(api),
                changes = api.changes.events,
                offline = offline,
                sharedChanges = sharedChanges,
            ),
        )
    }
}
