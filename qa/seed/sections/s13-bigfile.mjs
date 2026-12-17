// A large (~2.4 MB) PNG attachment on the showcase story.
import { attach } from "../issues.mjs";
import { png } from "../png.mjs";

export default async function bigfile(ctx) {
  const { o, state } = ctx;
  const story = state.show?.story;
  if (!story) { ctx.note("showcase story missing (s5)"); return; }
  await ctx.once("bigfile", async () => {
    const list = await ctx.list(o, o.w(`/issues/${story}/attachments`));
    if (list.some((a) => a.name === "load-test-heatmap.png")) return "exists";
    return attach(o, story, "load-test-heatmap.png", png(1000, 800, (x, y) => { const v = (Math.sin(x / 37) * Math.cos(y / 23) + 1) * 127; return [v | 0, (x * 7 + y * 13) % 256, (255 - v) | 0]; }));
  });
}
