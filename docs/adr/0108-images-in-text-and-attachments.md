# ADR 0108 — Images in text: attachment images load, external images do not

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0005 (sanitizing: how a stored image is shown), ADR 0086 (the insert row's Attach)
- Amended by — ADR 0117 (another issue's image pasted into text becomes its file name); ADR 0191 (attachment rows: a 42
  by 31.5px picture or a file tile)

## Context

ADR 0005 lets a document hold images whose address is `schoty-attachment:<uuid>` or https, and the server repeats that rule. The QA run of 2026-12-14 found that neither kind ever showed on the web: the page's CSP (`img-src 'self' data:`) blocks every https image, so readers see a broken image (A05-11); the description's Attach linked each file with an absolute URL that includes the instance's host, so images never previewed and the links break when the domain changes (A05-12); the attachment list had no thumbnails and the comment box had no Attach (A17-20). The server already serves a verified PNG, JPEG or GIF inline (`?inline=true`) and already accepts a `schoty-attachment:` image only when it names a ready, inline-servable attachment of the same issue, and replaces it with "Unavailable reference" for a reader once that is no longer true.

The owner chose, from the proposals document: for A05-11 option (c), keep https images stored but show a placeholder; for A05-12 option (b) for images (other files keep today's link); for A17-20 Attach in the comment box and thumbnails.

## Decision

1. **External images are stored, never fetched.** Allowing them in `img-src` would let any author make every reader's browser call a third-party host (tracking, against ADR 0019's "the server never fetches external content"), so the CSP is unchanged. The web editor and the comment renderer draw an https image as a muted placeholder, "External image (not loaded)", followed by its address as a link (opens in a new tab with `noopener noreferrer nofollow`). The document is not changed: the address saves back as it was, and a later refusal of https images (option (a)) remains possible.
2. **Attachment images load from the issue.** The editor package gains a host option `imageSource(src)` that returns the address to load, or nothing for a placeholder; it is drawn by a node view, so the stored `src` and the clipboard keep `schoty-attachment:<uuid>`. The web maps `schoty-attachment:<id>` to `/api/v2/workspaces/{ws}/issues/{issue}/attachments/{id}/content?inline=true` of the issue being shown: same origin, so the session cookie authenticates it and the CSP allows it, and no token or absolute URL is stored. Comments are drawn the same way. Without the option (the iOS page, ADR 0027) the stored address is used, as before. Where there is no issue (the New issue dialog), every image is a placeholder.
3. **Attach inserts images.** The insert row's Attach (description and, new, the comment box) uploads to the issue's attachments as before; each file the server verified as PNG, JPEG or GIF (`mediaType` from `complete`) is inserted as an image node `schoty-attachment:<id>` with the file name as `alt`; any other file keeps today's link. The comment box offers Attach only to someone who may change the issue (attaching needs that right); a file attached from a comment that is never sent stays in the issue's attachments.
4. **Thumbnails.** The Attachments list shows a small thumbnail (the same inline address) before the name of each ready attachment whose media type is PNG, JPEG or GIF; the name stays the download link.

## Consequences

- No server, contract or migration change: the validator, the read-time rewrite and Markdown export (`[image: alt]`) already handle attachment images.
- A description or comment can now show images uploaded to its issue; an image of another issue, a deleted attachment or one that is not an image is refused on write and shown as "Unavailable reference" on read, as before.
- Links inserted for non-image files still carry the host (A05-12's other half); a `schoty-attachment:` link form would need a validator and export change and is not part of this decision.
- iOS: its bundled editor (not rebuilt, freeze) still points `<img>` at `schoty-attachment:`, which its scheme handler serves; https images there keep trying to load. docs/IOS-DEBT.md.
