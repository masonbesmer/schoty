/**
 * Where the navigator's panel opens over the content instead of beside it (R1). The same range is written in
 * css/navigator.css and styles.css; drawer.test.ts keeps them equal. The issue view needs 721px for its properties
 * column, and beside the rail and the default 280px panel that takes a window of about 1075px; 1100px leaves room for
 * the content's margin and a slightly wider panel. Below 651px the phone layout's Menu button shows the navigator.
 */
export const DRAWER_QUERY = "(min-width: 651px) and (max-width: 1100px)";
