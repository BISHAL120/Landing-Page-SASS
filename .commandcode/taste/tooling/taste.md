# Taste

## Tooling
- Leans toward Next.js for frontend with a separate Express backend (rather than Next.js-only full-stack) when services like Redis and message queues are involved. Confidence: 0.6
- Cost-conscious: actively evaluates free-tier options and price/pros-cons tradeoffs between vendors before committing. Confidence: 0.6
- Prefers shadcn/ui components (e.g., the Embla-based `Carousel`) for standard UI patterns like sliders/carousels over hand-rolled custom implementations — asked to swap a custom motion carousel for the shadcn Carousel when it wasn't working. Confidence: 0.8

## Git
- Wants meaningful, descriptive commit messages that summarize the actual changed files, not generic one-liners — explicitly asked to "write a meaningful commit message" and commit the change. Confidence: 1.0

## Icons
- Prefers the `@hugeicons` icon library (core-free icons rendered via `@hugeicons/react`) for UI icons such as arrows, plus/close, and stars — consistently used for sidebar, metric, feature-card, and decorative icons in newly built sections. Confidence: 0.7

## Animation
- Prefers the `motion` library (`motion/react`, the framer-motion successor) for UI animation and smooth motion effects. Confidence: 0.8

## Planning
- Uses and expects a formal plan-mode workflow for larger features: enter plan mode, ask clarifying questions (with recommended options) before finalizing the plan, and get plan approval before implementation begins. Confidence: 0.8
