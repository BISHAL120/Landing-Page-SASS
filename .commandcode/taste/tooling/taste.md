# Taste

## Tooling
- Leans toward Next.js for frontend with a separate Express backend (rather than Next.js-only full-stack) when services like Redis and message queues are involved. Confidence: 0.6
- Wants browser automation (specifically the Playwright MCP server) wired into the assistant so it can see its own UI output, screenshot pages, and self-correct mistakes — prefers being set up with a one-command MCP add (e.g., `cmd mcp add playwright -- npx -y @playwright/mcp@latest`) over manual configuration. Confidence: 0.8
- Expects UI deliverables to be verified in a real browser via Playwright MCP when requested (e.g., "verify the UI result you make with playwright mcp") as part of the delivery checklist — the tool is expected to be used, not substituted with custom screenshot scripts. Confidence: 0.7
- Cost-conscious: actively evaluates free-tier options and price/pros-cons tradeoffs between vendors before committing. Confidence: 0.7
- Plans to use Cloudflare for all resources and services (hosting, storage, edge services) where possible. Confidence: 0.6
- Avoids Stripe for payments — prefers payment gateways that are actually available in their country. Confidence: 0.6
- Builds the UI with Next.js + React + Tailwind CSS. Confidence: 0.8
- Prefers shadcn/ui components for standard UI patterns over hand-rolled custom implementations — asked to swap a custom motion carousel for the shadcn Carousel, and explicitly requested ALL charts (stat-card mini charts, main chart, funnel) be built from the project's shadcn chart component (`components/ui/chart.tsx`, wrapping recharts: `ChartContainer`, `ChartTooltip`, `ChartLegend`) rather than custom SVG charts; also explicitly forbade composing charts from raw recharts directly ("for the chart don't use raw rechart, use shadcn ui chart component") — the shadcn wrapper/API (`ChartContainer` + config-driven `var(--color-*)` styling) must be used, even if underlying recharts primitives remain inside it. Confidence: 0.95
- References shadcn's named chart examples by name as the implementation spec and expects charts to be rebuilt to match that exact pattern — e.g., "Area Chart - Interactive" for the main big chart and "Area Chart - Gradient" for stat-card mini charts ("fix all these chart with the mentioned charts") — reinforced again when the user pasted the full reference code for both patterns and asked to rebuild the charts to match them exactly. Confidence: 0.9

## Git
- Wants meaningful, descriptive commit messages that summarize the actual changed files, not generic one-liners — explicitly asked to "write a meaningful commit message" and commit the change. Confidence: 1.0
- Prefers commits scoped to just the file(s) the current task changed ("the changed file") — unrelated pre-existing uncommitted work (other sections, design assets, tooling files) is left out of the commit. Confidence: 0.7

## Icons
- Prefers the `@hugeicons` icon library (core-free icons rendered via `@hugeicons/react`) for UI icons such as arrows, plus/close, and stars — consistently used for sidebar, metric, feature-card, and decorative icons in newly built sections. Confidence: 0.7

## Animation
- Prefers the `motion` library (`motion/react`, the framer-motion successor) for UI animation and smooth motion effects. Confidence: 0.8

## Planning
- Uses and expects a formal plan-mode workflow for larger features: enter plan mode, ask clarifying questions (with recommended options) before finalizing the plan, and get plan approval before implementation begins. Confidence: 0.8
arger features: enter plan mode, ask clarifying questions (with recommended options) before finalizing the plan, and get plan approval before implementation begins. Confidence: 0.8
