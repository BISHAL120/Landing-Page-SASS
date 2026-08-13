# Taste

## Design
- Prefers modern, 3D, interactive landing page designs with no "AI-vibe" aesthetic. Confidence: 0.8
- Wants designs and generated images kept simple with only necessary content — no excessive text or clutter. Confidence: 0.8
- Uses reference images as inspiration and wants high-quality, detailed, section-specific images for development (e.g., hero images with empty space for text on one side and the product on the other). Confidence: 0.7
- When a design/reference image is provided for a section, expects the implementation to match it EXACTLY — same colors, layout, spacing, and details (pixel-perfect fidelity to the mockup), not an approximation. This includes catching and adding subtle decorative elements (e.g., background glow curves) that are in the reference but missing from the implementation. Confidence: 0.95
- Prefers decorative glow effects to reuse the same brand accent color as neighboring elements (e.g., matching the card ring/border) rather than introducing a new hue. Confidence: 0.6
- Prefers compact UI sections with restrained height and vertical padding — dislikes overly tall or oversized sections and will ask to trim them down, often specifying an exact max-height (e.g., "max height will be 100px"). Confidence: 0.85

## Architecture
- Prefers a component-based approach when building the UI, with each distinct part of the page (e.g., header/navbar, hero section) as its own separate component. Confidence: 0.9
- Requires every section to be fully responsive across all device types — PC, laptop, tablet, and mobile — not just desktop and mobile. Confidence: 0.9

## Workflow
- After building a section from a design reference, expects the result to be visually verified against the reference (e.g., via screenshots) before delivery, not just assumed correct from code. Confidence: 0.8
- Stores design reference images per section in a `design/landing-sections/` folder with separate device-variant subfolders (`mobile/`, `tablet/`) and numbered filenames (`01-hero.png`), and supplies these per-breakpoint references so each device layout matches its own image. Confidence: 0.7
- When fixing a responsive layout issue, expects the fix to be scoped strictly to the requested breakpoint — other breakpoints' markup and CSS must remain untouched (e.g., "only for large screen, don't change the css for small screen"). Confidence: 0.8
- Supplies per-section markdown component design guides (e.g., `design/landing-sections/details/stats-section-component-guide.md`) as the authoritative spec for building a component — layout, colors, spacing, and copy values — alongside reference images, and expects the component to be built to match the guide. Confidence: 0.7

