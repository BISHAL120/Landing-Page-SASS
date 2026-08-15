# Taste
- Prefers short, straight-to-the-point answers with no unwanted or extra content — "straight cut" responses, even for brainstorming. Confidence: 0.95
- Wants responses to stay focused only on what was asked; unsolicited suggestions should only come when explicitly invited. Confidence: 0.8
- When giving a fix instruction, is open to the assistant proposing a better/cleaner implementation approach instead of executing the instruction literally (e.g., "if you have any better approach… you can do that as well"). Confidence: 0.6
- When new requirements emerge mid-project, expects all related planning documents (PRD, plan/architecture files) to be updated in sync rather than only mentioned in chat. Confidence: 0.8
- Prefers using a senior code-review agent to review components for code quality, best practices, and security, and expects a structured report with concrete line references and specific recommendations. Confidence: 0.7
- When asked to review/fix code, wants changes limited strictly to code-quality/bug fixes and explicitly avoids design, color, text, font, or layout changes. Confidence: 0.8
- Prefers a test → review → fix → commit workflow: after making changes, test the changed file (project typecheck + lint, plus browser verification where relevant), fix any issues found, then commit with a meaningful message rather than leaving changes uncommitted. Confidence: 0.98
- When a responsiveness bug is reported, expects the fix to be validated against every relevant breakpoint in a real rendered browser (e.g., headless Chrome/CDP screenshots and geometry measurements at laptop, tablet, and mobile widths) before delivery, not just reasoned about from code. Confidence: 0.9
- Expects interactive UI behaviors (e.g., click-to-switch charts, hover tooltips) to be verified by actually simulating the interactions in a real browser (mouse moves, clicks) and checking the resulting DOM state — not just static screenshots — before delivery. Confidence: 0.7
er (e.g., headless Chrome/CDP screenshots and geometry measurements at laptop, tablet, and mobile widths) before delivery, not just reasoned about from code. Confidence: 0.8
 click-to-switch charts, hover tooltips) to be verified by actually simulating the interactions in a real browser (mouse moves, clicks) and checking the resulting DOM state — not just static screenshots — before delivery. Confidence: 0.7
er (e.g., headless Chrome/CDP screenshots and geometry measurements at laptop, tablet, and mobile widths) before delivery, not just reasoned about from code. Confidence: 0.8
