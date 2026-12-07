# Shared Vue 3 components

Empty in the skeleton (nuoikenh#70). Components used by the Directus extensions go here: list, form, empty, loading and error states, and the review card (tech-stack.md, "UI design system (D37)").

Rules:

- Style only with the CSS variables from `../tokens/tokens.css` (`--nk-*`). Hard-coded colours, sizes and fonts are rejected in code review.
- Before adding a component, check that one here does not already do the job.
