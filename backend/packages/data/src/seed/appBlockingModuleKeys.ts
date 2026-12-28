/** Keys and `owner_module_id` values of the app blocking module's two system databases. */
export const APP_BLOCKING_SETTINGS_MODULE_ID = "appBlockingSettings";
export const APP_BLOCKING_PAUSES_MODULE_ID = "appBlockingPauses";

export const APP_BLOCKING_LANDING_PAGES = ["overview", "calendar", "journal"] as const;
export const APP_BLOCKING_DEFAULT_LANDING_PAGE = "overview";
export const APP_BLOCKING_DEFAULT_WAIT_SECONDS = 15;
export const APP_BLOCKING_MIN_WAIT_SECONDS = 5;
export const APP_BLOCKING_MAX_WAIT_SECONDS = 300;
export const APP_BLOCKING_MAX_WAITED_SECONDS = 86400;
/** Minutes after being let through to an app during which opening it again skips the pause; 0 switches the window off. */
export const APP_BLOCKING_DEFAULT_RETURN_MINUTES = 0;
export const APP_BLOCKING_MIN_RETURN_MINUTES = 0;
export const APP_BLOCKING_MAX_RETURN_MINUTES = 720;
export const APP_BLOCKING_MAX_APP_KEY_LENGTH = 200;
/** Whether the person may go on to the blocked app before the wait is over. */
export const APP_BLOCKING_DEFAULT_ALLOW_SKIP = true;
