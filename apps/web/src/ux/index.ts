/**
 * The shared UX layer, in one import: `import { Button, Notice, Section, Steps, announce, ask } from "./ux/index.ts";`
 * (from a file in src/; "../ux/index.ts" from src/admin/). README.md next to this file lists every primitive, its props and
 * the Laws of UX it enforces. Area code builds with these and adds no primitives of its own.
 */
export { Button, IconButton, buttonClass, type Variant } from "./Button.tsx";
export { Breadcrumbs, type Crumb } from "./Breadcrumbs.tsx";
export { flashChanged, useFlashOnChange } from "./changed.ts";
export { CompareChoice, type CompareOption } from "./Compare.tsx";
export { compactCode, digitsOnly, normaliseEmail, normaliseIssueKey, parseDate, parseNumber, parseTime, tidyText } from "./forgiving.ts";
export { Divider, FieldGroup, Section, Toolbar, type SectionTone } from "./Layout.tsx";
export { FILTER_AFTER, Menu, MoreMenu, useMenuButton, type MenuPoint, type MoreItem } from "./Menu.tsx";
export { Marker, type MarkerTone } from "./Marker.tsx";
export { Notice, type Tone } from "./Notice.tsx";
export { LimitMeter, Progress, ProgressBar, Steps, limitState } from "./Progress.tsx";
export { fill, lastUsed, recentIds, rememberLastUsed, useRecent, withRecent } from "./remember.ts";
export { ErrorState, SuccessState } from "./Result.tsx";
export { SearchSelect, searchSelectItems, type SearchOption } from "./SearchSelect.tsx";
export { SkeletonGrid, SkeletonList, SkeletonTable, SkeletonText } from "./Skeleton.tsx";

// The older shared parts, so that one import serves an area.
export { announce, say } from "../announce.tsx";
export { ask, type Question } from "../confirm.tsx";
export { Dialog, DialogActions, FormActions } from "../Dialog.tsx";
export { EmptyState, focusFilter } from "../EmptyState.tsx";
export { Alert, CopyButton, CountInput, Field, Form, FormError, TextAreaField, TimeField, TokenField, useAction, wayOn, type Normalise } from "../forms.tsx";
export { LoadFailed, NamesMissing } from "../LoadFailed.tsx";
export { LoadMore } from "../LoadMore.tsx";
export { Loading, PageLoading, SkeletonBoard, SkeletonCards, SkeletonRows, useShownAfter, type LoadShape } from "../loading.tsx";
export { Picker, type Option } from "../Picker.tsx";
export { Popover } from "../Popover.tsx";
export { SelectPopup, type SelectItem } from "../SelectPopup.tsx";
export { TableScroll } from "../Table.tsx";
export { InfoTip } from "../Tip.tsx";
export { cut, tip } from "../tooltip.ts";
export { DateChoice, TypedDate } from "../DatePicker.tsx";
export { chord, enterKeys, isSubmitChord } from "../keyboard.ts";
