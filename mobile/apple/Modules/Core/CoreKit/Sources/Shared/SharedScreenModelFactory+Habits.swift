@preconcurrency internal import SharedSDK

// MARK: - Habits
extension SharedScreenModelFactory {

    public func makeHabits() -> any HabitsScreenModel {
        SharedHabitsScreenModel(sdk.habits.habitsViewModel())
    }
}
