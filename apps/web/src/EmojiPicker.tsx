import { useRef, useState, type KeyboardEvent } from "react";

/** Common Unicode emoji with their CLDR names (ADR 0086): characters only, no images or fonts. */
const EMOJI: [string, string][] = [
  ["😀", "grinning face"], ["😃", "grinning face with big eyes"], ["😄", "grinning face with smiling eyes"], ["😁", "beaming face with smiling eyes"],
  ["🙂", "slightly smiling face"], ["🙃", "upside-down face"], ["😉", "winking face"], ["😊", "smiling face with smiling eyes"],
  ["🤪", "zany face"], ["🤗", "smiling face with open hands"], ["🤔", "thinking face"], ["🤨", "face with raised eyebrow"],
  ["😐", "neutral face"], ["😑", "expressionless face"], ["😶", "face without mouth"], ["🙄", "face with rolling eyes"],
  ["😏", "smirking face"], ["😬", "grimacing face"], ["😌", "relieved face"], ["😔", "pensive face"],
  ["🤯", "exploding head"], ["🥳", "partying face"], ["😎", "smiling face with sunglasses"], ["🤓", "nerd face"],
  ["😕", "confused face"], ["😟", "worried face"], ["😮", "face with open mouth"], ["😲", "astonished face"],
  ["😱", "face screaming in fear"], ["😩", "weary face"], ["😤", "face with steam from nose"], ["😡", "enraged face"],
  ["😠", "angry face"], ["🤬", "face with symbols on mouth"], ["💀", "skull"], ["💩", "pile of poo"],
  ["👋", "waving hand"], ["🤚", "raised back of hand"], ["✋", "raised hand"], ["👌", "OK hand"],
  ["✌️", "victory hand"], ["🤞", "crossed fingers"], ["🤘", "sign of the horns"], ["👈", "backhand index pointing left"],
  ["👉", "backhand index pointing right"], ["👆", "backhand index pointing up"], ["👇", "backhand index pointing down"], ["👍", "thumbs up"],
  ["👎", "thumbs down"], ["✊", "raised fist"], ["👊", "oncoming fist"], ["👏", "clapping hands"],
  ["🙌", "raising hands"], ["🤝", "handshake"], ["🙏", "folded hands"], ["💪", "flexed biceps"],
  ["👀", "eyes"], ["🧠", "brain"], ["❤️", "red heart"], ["🧡", "orange heart"],
  ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"], ["💜", "purple heart"],
  ["🖤", "black heart"], ["💔", "broken heart"], ["💯", "hundred points"], ["💥", "collision"],
  ["✨", "sparkles"], ["⭐", "star"], ["🌟", "glowing star"], ["⚡", "high voltage"],
  ["☀️", "sun"], ["🌈", "rainbow"], ["☁️", "cloud"], ["❄️", "snowflake"],
  ["🎉", "party popper"], ["🎊", "confetti ball"], ["🎁", "wrapped gift"], ["🏆", "trophy"],
  ["🥇", "1st place medal"], ["🎯", "bullseye"], ["🚀", "rocket"], ["✈️", "airplane"],
  ["🚧", "construction"], ["🚨", "police car light"], ["⏰", "alarm clock"], ["⏳", "hourglass not done"],
  ["📅", "calendar"], ["📌", "pushpin"], ["📎", "paperclip"], ["📝", "memo"],
  ["📈", "chart increasing"], ["📉", "chart decreasing"], ["📊", "bar chart"], ["📦", "package"],
  ["💡", "light bulb"], ["🔍", "magnifying glass tilted left"], ["🔒", "locked"], ["🔑", "key"],
  ["🔧", "wrench"], ["🔨", "hammer"], ["⚙️", "gear"], ["🐛", "bug"],
  ["💻", "laptop"], ["🖥️", "desktop computer"], ["📱", "mobile phone"], ["☕", "hot beverage"],
  ["✅", "check mark button"], ["✔️", "check mark"], ["❌", "cross mark"], ["⚠️", "warning"],
  ["⛔", "no entry"], ["❓", "red question mark"], ["❗", "red exclamation mark"], ["➕", "plus"],
  ["➖", "minus"], ["🔴", "red circle"], ["🟡", "yellow circle"], ["🟢", "green circle"],
];

/** Cells per row of the grid; insert-row.css draws the same number of columns. */
const COLUMNS = 8;

/**
 * Search by name and a grid of emoji buttons. ArrowDown from the search goes into the grid, where the arrows, Home
 * and End move; Enter in the search picks the first match. The grid is one Tab stop (roving tabindex).
 */
export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const shown = EMOJI.filter(([, name]) => name.toLowerCase().includes(query.trim().toLowerCase()));
  const go = (index: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, index));
    setActive(next);
    grid.current?.querySelectorAll("button")[next]?.focus();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowLeft: active - 1, ArrowRight: active + 1, ArrowUp: active - COLUMNS, ArrowDown: active + COLUMNS, Home: 0, End: shown.length - 1 };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && target < 0) { (grid.current?.previousElementSibling as HTMLElement | null)?.focus(); return; }
    go(target);
  };
  return <div className="emoji-picker">
    <input type="search" aria-label="Search emoji" placeholder="Search emoji" value={query} data-autofocus
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" && shown.length) { event.preventDefault(); go(0); }
        const first = shown[0];
        if (event.key === "Enter" && first) { event.preventDefault(); onPick(first[0]); }
      }} />
    <div ref={grid} className="emoji-grid" role="group" aria-label="Emoji" onKeyDown={keys}>
      {shown.map(([emoji, name], index) => <button key={name} type="button" className="quiet" aria-label={name} title={name}
        tabIndex={index === active ? 0 : -1} onClick={() => { onPick(emoji); }}>{emoji}</button>)}
    </div>
    {!shown.length && <p className="muted" role="status">No emoji match “{query.trim()}”.</p>}
  </div>;
}
