# Taste

## Design
- Prefers modern, 3D, interactive landing page designs with no "AI-vibe" aesthetic. Confidence: 0.8
- Wants designs and generated images kept simple with only necessary content — no excessive text or clutter. Confidence: 0.8
- Uses reference images as inspiration and wants high-quality, detailed, section-specific images for development (e.g., hero images with empty space for text on one side and the product on the other). Confidence: 0.7
- When a design/reference image is provided for a section, expects the implementation to match it EXACTLY — same colors, layout, spacing, and details (pixel-perfect fidelity to the mockup), not an approximation. This includes catching and adding subtle decorative elements (e.g., background glow curves) that are in the reference but missing from the implementation. Confidence: 0.95
- Prefers decorative glow effects to reuse the same brand accent color as neighboring elements (e.g., matching the card ring/border) rather than introducing a new hue — the orange #FF5C00 accent is used consistently for hero/dashboard glow arcs, mockup glow borders, metric icons, and active-state highlights. Confidence: 0.8
- Prefers compact UI sections with restrained height and vertical padding — dislikes overly tall or oversized sections and will ask to trim them down, often specifying an exact max-height (e.g., "max height will be 100px"). Confidence: 0.85
- Prefers decorative/glow effects to be reused across sections for visual consistency — e.g., asked to replicate the hero section's rounded half-circle glow arcs in another section ("like the hero section add that effect also"). Confidence: 0.7
- When a decorative background effect is requested for a section, expects it to span the entire section background at the section level (e.g., a hero-style half-circle arc), not a diffuse glow blob scoped to an inner component like the carousel — will correct if the effect lands in the wrong place. Confidence: 0.7
- Prefers clean layered drop shadows on cards over decorative corner-glow bracket effects — explicitly asked to remove a corner-glow effect and add a card shadow instead. Confidence: 0.7
- Prefers carousels to loop infinitely, with cards scaling from 0 to 100% as they enter the viewport and back down to 0 as they exit. Confidence: 0.7
- Prefers carousels to auto-advance on their own (autoplay) in a continuous loop rather than requiring manual navigation. Confidence: 0.7
- Prefers carousel cards to hold a single image each rather than multi-image/multi-element layouts. Confidence: 0.7
- Prefers carousel cards to have staggered per-card tilt/rotate effects (each card rotated and translated slightly differently, e.g., 3°, −4°, 5°…, applied at desktop width) to give the row a tilted collage look. Confidence: 0.7
- Prefers smooth, gliding animation transitions over abrupt snapping/jumping — e.g., carousel autoplay should glide between slides over a set duration rather than jump instantly. Confidence: 0.7
- Prefers carousel autoplay to begin immediately on page load (first slide delay of 0ms) rather than waiting out the full initial delay before the first advance. Confidence: 0.7

## Architecture
- Prefers a component-based approach when building the UI, with each distinct part of the page (e.g., header/navbar, hero section) as its own separate component. Confidence: 0.9
- Requires every section to be fully responsive across all device types — PC, laptop, tablet, and mobile — not just desktop and mobile. Confidence: 0.95
- Prefers responsive preview images to swap to distinct per-device assets at breakpoints (desktop vs tablet/mobile) and to preserve each asset's intrinsic aspect ratio rather than squishing all variants into one fixed box. Confidence: 0.7

## Workflow
- After building a section from a design reference, expects the result to be visually verified against the reference (e.g., via screenshots) before delivery, not just assumed correct from code. Confidence: 0.8
- Stores design reference images per section in a `design/landing-sections/` folder with separate device-variant subfolders (`mobile/`, `tablet/`) and numbered filenames (`01-hero.png`), and supplies these per-breakpoint references so each device layout matches its own image. Confidence: 0.7
- When fixing a responsive layout issue, expects the fix to be scoped strictly to the requested breakpoint — other breakpoints' markup and CSS must remain untouched (e.g., "only for large screen, don't change the css for small screen"). Confidence: 0.8
- When given a fix request, verifies the fix's root cause by measuring actual rendered geometry (e.g., `document.documentElement.scrollWidth` vs viewport, element bounding rects at each breakpoint) in a real browser before and after the change, rather than relying on code inspection alone — drove headless Chrome via CDP at multiple widths to confirm no overflow and that cards/curves connect properly. Confidence: 0.8
- Prefers the diff to be minimal and scoped to the exact problem — e.g., a one-container change to a component's layout instead of a broad rewrite, and reverting exploratory changes (like an unnecessary SVG width tweak) that aren't part of the fix. Confidence: 0.8
- Is comfortable with the assistant starting/using local dev servers and headless browser tooling to verify UI fixes, as long as pre-existing processes (e.g., a dev server already on port 3000) are left untouched and cleanup is done afterward. Confidence: 0.8
- Values "no design change" instructions being honored literally — the user explicitly said "don't make any design change or layout change" when requesting the hero responsiveness fix, and the assistant kept the fix purely functional, reverting its own cosmetic glow-arc tweak once it wasn't needed. Confidence: 0.9
- Supplies per-section markdown component design guides (e.g., `design/landing-sections/details/stats-section-component-guide.md`) as the authoritative spec for building a component — layout, colors, spacing, and copy values — alongside reference images, and expects the component to be built to match the guide. Confidence: 0.7
- When given multiple device-specific reference images for a section, expects the assistant to first visualize/analyze all of them, then produce a plan, and only then implement — planning precedes coding. Confidence: 0.8
- Is comfortable using online placeholder/demo images (e.g., seeded stock-photo URLs) during development that will be swapped for real assets later, prioritizing layout/design fidelity over final artwork. Confidence: 0.7

g., seeded stock-photo URLs) during development that will be swapped for real assets later, prioritizing layout/design fidelity over final artwork. Confidence: 0.7

