import { useLeaveGuard } from "../leave.ts";
import { useRoute } from "../route.ts";

/**
 * Asks before changes not saved in a settings form are lost by leaving its page (Laws of UX: Zeigarnik effect, cognitive bias):
 * following a link, Back, reloading or signing out. Staying in the same section and item keeps the form, so it asks nothing.
 * Apart from common.tsx, which unit tests import without a window.
 */
export function useSettingsGuard(dirty: boolean, what: string) {
  const route = useRoute();
  useLeaveGuard(dirty, { title: "Leave without saving?", detail: `Your changes to ${what} are not saved.` },
    (to) => to.workspace === route.workspace && to.settings === route.settings && to.item === route.item);
}
