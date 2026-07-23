# task_015 — Load history spinner

Small UX follow-up to task_014: show a spinner while the on-demand position history request runs.

- Add a reusable `src/components/ui/Spinner.tsx` (inline `animate-spin` SVG, inherits `currentColor`).
- Use it in the PositionCard "Load history" button loading state (spinner + "Loading…").
