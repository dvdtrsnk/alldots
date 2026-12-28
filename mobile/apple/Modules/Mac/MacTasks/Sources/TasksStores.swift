import CoreKit
import MacKit

// MARK: - Stores
typealias TasksStore = ScreenStore<TasksState, TasksAction, TasksEffect>
typealias ItemDetailsStore = ScreenStore<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>
typealias InviteePickerStore = ScreenStore<InviteePickerState, InviteePickerAction, InviteePickerEffect>
typealias MemberPickerStore = ScreenStore<MemberPickerState, MemberPickerAction, MemberPickerEffect>
