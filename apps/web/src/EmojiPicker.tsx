import { useRef, useState, type KeyboardEvent } from "react";
import { tip } from "./tooltip.ts";
import { useRecent } from "./ux/remember.ts";

/** Common Unicode emoji with their CLDR names (ADR 0086), and other words people look for them by: characters only, no images or fonts. */
export const EMOJI: [string, string, string?][] = [
  ["😀", "grinning face", "smile happy"], ["😃", "grinning face with big eyes", "smile happy"], ["😄", "grinning face with smiling eyes", "smile laugh happy"], ["😁", "beaming face with smiling eyes", "smile laugh grin"],
  ["🙂", "slightly smiling face", "smile"], ["🙃", "upside-down face"], ["😉", "winking face"], ["😊", "smiling face with smiling eyes", "smile blush"],
  ["🤪", "zany face"], ["🤗", "smiling face with open hands", "smile hug"], ["🤔", "thinking face", "hmm"], ["🤨", "face with raised eyebrow"],
  ["😐", "neutral face"], ["😑", "expressionless face"], ["😶", "face without mouth"], ["🙄", "face with rolling eyes"],
  ["😏", "smirking face"], ["😬", "grimacing face"], ["😌", "relieved face"], ["😔", "pensive face", "sad"],
  ["🤯", "exploding head", "mind blown"], ["🥳", "partying face", "celebrate"], ["😎", "smiling face with sunglasses", "smile cool"], ["🤓", "nerd face"],
  ["😕", "confused face"], ["😟", "worried face", "sad"], ["😮", "face with open mouth"], ["😲", "astonished face"],
  ["😱", "face screaming in fear", "scared"], ["😩", "weary face"], ["😤", "face with steam from nose"], ["😡", "enraged face", "mad"],
  ["😠", "angry face", "mad"], ["🤬", "face with symbols on mouth"], ["💀", "skull"], ["💩", "pile of poo", "poop"],
  ["👋", "waving hand", "hello hi bye"], ["🤚", "raised back of hand"], ["✋", "raised hand"], ["👌", "OK hand", "okay"],
  ["✌️", "victory hand", "peace"], ["🤞", "crossed fingers", "luck"], ["🤘", "sign of the horns"], ["👈", "backhand index pointing left"],
  ["👉", "backhand index pointing right"], ["👆", "backhand index pointing up"], ["👇", "backhand index pointing down"], ["👍", "thumbs up", "+1 like yes approve"],
  ["👎", "thumbs down", "-1 dislike no"], ["✊", "raised fist"], ["👊", "oncoming fist"], ["👏", "clapping hands", "applause"],
  ["🙌", "raising hands", "hooray"], ["🤝", "handshake"], ["🙏", "folded hands", "thanks please pray"], ["💪", "flexed biceps", "strong"],
  ["👀", "eyes", "look watch"], ["🧠", "brain"], ["❤️", "red heart", "love"], ["🧡", "orange heart"],
  ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"], ["💜", "purple heart"],
  ["🖤", "black heart"], ["💔", "broken heart"], ["💯", "hundred points", "100 score"], ["💥", "collision", "boom"],
  ["✨", "sparkles"], ["⭐", "star"], ["🌟", "glowing star"], ["⚡", "high voltage", "lightning zap"],
  ["☀️", "sun"], ["🌈", "rainbow"], ["☁️", "cloud"], ["❄️", "snowflake"],
  ["🎉", "party popper", "tada celebrate"], ["🎊", "confetti ball"], ["🎁", "wrapped gift", "present"], ["🏆", "trophy", "win award"],
  ["🥇", "1st place medal", "gold first winner"], ["🎯", "bullseye", "target"], ["🚀", "rocket", "launch ship"], ["✈️", "airplane"],
  ["🚧", "construction", "wip"], ["🚨", "police car light", "alert siren"], ["⏰", "alarm clock", "time"], ["⏳", "hourglass not done", "wait time"],
  ["📅", "calendar", "date"], ["📌", "pushpin", "pin"], ["📎", "paperclip", "attachment"], ["📝", "memo", "note write"],
  ["📈", "chart increasing"], ["📉", "chart decreasing"], ["📊", "bar chart"], ["📦", "package", "box release"],
  ["💡", "light bulb", "idea"], ["🔍", "magnifying glass tilted left", "search find"], ["🔒", "locked", "lock secure"], ["🔑", "key"],
  ["🔧", "wrench", "fix tool"], ["🔨", "hammer", "build tool"], ["⚙️", "gear", "settings"], ["🐛", "bug", "insect"],
  ["💻", "laptop", "computer"], ["🖥️", "desktop computer", "monitor screen"], ["📱", "mobile phone", "phone"], ["☕", "hot beverage", "coffee tea"],
  ["✅", "check mark button", "done yes tick ok"], ["✔️", "check mark", "done yes tick"], ["❌", "cross mark", "no wrong x"], ["⚠️", "warning", "caution"],
  ["⛔", "no entry", "stop forbidden"], ["❓", "red question mark", "why what"], ["❗", "red exclamation mark", "important"], ["➕", "plus"],
  ["➖", "minus"], ["🔴", "red circle"], ["🟡", "yellow circle"], ["🟢", "green circle"],
];

/** The emoji a text finds, by name or another word for it: those with a word that is the text first ("ok" before "smoke"). */
export function emojiFor(query: string) {
  const wanted = query.trim().toLowerCase();
  const text = ([, name, other = ""]: typeof EMOJI[number]) => `${name} ${other}`.toLowerCase();
  const found = EMOJI.filter((emoji) => text(emoji).includes(wanted));
  const whole = (emoji: typeof EMOJI[number]) => text(emoji).split(" ").includes(wanted);
  return wanted ? [...found.filter(whole), ...found.filter((emoji) => !whole(emoji))] : found;
}

/** Cells per row of the grid as it is drawn: insert-row.css gives touch screens fewer, wider ones (R03b-19). */
const columns = (grid: HTMLElement | null) => grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1;

/** The emoji to show: with nothing searched, the recently used ones first (choice overload: what is used most is nearest). */
export function emojiShown(query: string, recent: readonly string[]) {
  const found = emojiFor(query);
  if (query.trim() || recent.length === 0) return found;
  const first = recent.flatMap((emoji) => { const known = EMOJI.find(([char]) => char === emoji); return known ? [known] : []; });
  return [...first, ...found.filter(([char]) => !recent.includes(char))];
}

/**
 * Search by name and a grid of emoji buttons, the recently used ones first. ArrowDown from the search goes into the grid, where the arrows, Home
 * and End move; Enter in the search picks the first match. The grid is one Tab stop (roving tabindex).
 */
export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const [recent, used] = useRecent("recent:emoji", 8);
  const shown = emojiShown(query, recent);
  const choose = (emoji: string) => { used(emoji); onPick(emoji); };
  const go = (index: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, index));
    setActive(next);
    grid.current?.querySelectorAll("button")[next]?.focus();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowLeft: active - 1, ArrowRight: active + 1, ArrowUp: active - columns(grid.current), ArrowDown: active + columns(grid.current), Home: 0, End: shown.length - 1 };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && target < 0) { (grid.current?.previousElementSibling as HTMLElement | null)?.focus(); return; }
    go(target);
  };
  return <div className="emoji-picker">
    {/* Not type="search": there Escape only clears the text, and the picker needed a second one to close (P03-021). */}
    <input type="text" role="searchbox" aria-label="Search emoji" autoComplete="off" placeholder="Search emoji" value={query} data-autofocus
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" && shown.length) { event.preventDefault(); go(0); }
        const first = shown[0];
        if (event.key === "Enter" && first) { event.preventDefault(); choose(first[0]); }
      }} />
    <div ref={grid} className="emoji-grid" role="group" aria-label="Emoji" onKeyDown={keys}>
      {shown.map(([emoji, name], index) => <button key={name} type="button" className="quiet" aria-label={name} {...tip(name)}
        tabIndex={index === active ? 0 : -1} onClick={() => { choose(emoji); }}>{emoji}</button>)}
    </div>
    {!shown.length && <p className="muted" role="status">No emoji match “{query.trim()}”.</p>}
  </div>;
}
