# Yomirra — Unslop light polish

Reference: [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0. Adapted its nine-pass method to Yomirra's established Ink & Paper design; no upstream scripts or dependencies were installed.

## Direction
- Product: a multi-source manga, manhwa and manhua reader for finding stories, resuming chapters and organizing a personal library.
- Character: editorial, tactile, composed.
- World: sumi ink on washi paper, with the comic cover taking the color and detail.
- Moments: real cover art; current chapter and reading progress.
- Signature: printed chapter/rank marker, not an accent on every label.

## Baseline evidence
The production alias resolved to Vercel READY at Git commit `f8e9926a4330490336011c84087fc968022bb225`; the public request was met by a Vercel Security Checkpoint (429). No bypass was attempted. Visual evidence instead comes from [the exact main browser smoke run](https://github.com/rzqllh/Yomirra/actions/runs/51290021202), artifact `17646530049`, verified SHA-256 `0b7c6ccbbad774b4c5a916750583162482a2f0265801f17489f9dc43596e4308`. Home/library, 320px light and dark settings, dark WebKit and reader settings screenshots were inspected. Fixtures are not production catalogue availability evidence. The existing public screenshot assets are historical reference only.

The existing composition is intentional. Print edges, paper texture, dock, book cover visual, semantic accent, theme/pigment choices and reader chrome are retained.

## Nine passes
1. **Spacing:** return-home controls use a consistent 8/12px rhythm; report choices stack in a single readable column on narrow phones, with 44px minimum target.
2. **Color:** home eyebrow and inactive settings navigation no longer compete with primary actions; remove decorative accent washes from the spotlight/collection icon tiles. Retain all five Ink pigments and separate semantic/destructive states.
3. **Icons:** report options use the existing Phosphor icon family, same 18px size, hidden from assistive technology where text provides the name.
4. **Copy:** accepted home wording stays, sentence case; error badge sentence case; report categories sent to the API remain unchanged.
5. **Type:** caption/metadata styles are 12px and 11px for compact stamps, natural tracking and tabular figures. Comic titles and editorial headline use a calmer weight; title line limits retained.
6. **Layout:** preserve routes, section order, search state, tray and dock, and reader actions. Settings category buttons use quiet inactive surfaces at the existing viewport positions.
7. **Details:** selected report choice exposes pressed state, optional details textarea has an associated label, keyboard focus remains visible; quiet caption hairline rather than repeated chunky stamp.
8. **Visuals:** keep actual comic art; no generated artwork, fabricated catalogue content, or image rehosting. Reader image error removes redundant text/icon shadows.
9. **Motion:** remove competing spotlight CSS wipe and JS slide, cover hover zoom, large card entrance distance and late stagger; remove decorative shimmer over still-loading page placeholders, preserving load state. Existing reduced-motion and reading preference mechanisms remain.

## Scope
No source, account, catalogue, progress, offline, reader mode, event, API or deployment behavior changed. Verify the candidate's browser CI and compare screenshot artifact before release. Physical iPhone/PWA verification remains an owner/device check as before.
