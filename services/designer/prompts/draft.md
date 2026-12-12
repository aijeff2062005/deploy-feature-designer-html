Build the default screen `{{screen_id}}` now.

Screen:
{{screen}}

Build only the initial state shown immediately when the user opens the screen. State notes and conditional branches are stored separately and are not part of this render input.

Selected local illustration for this screen (if applicable):
{{style_asset}}

Must show (exact texts): {{must_show}}
Images: use only the supplied local illustration or user-provided assets. Do not fetch, search for, or add external images.
Other screens and their canonical IDs (for `data-goto`):
{{others}}
For every required destination in the approved `navigation` contract, attach `data-goto` with that exact canonical screen ID to the corresponding interactive control. Never derive an ID from the button label, action description, or screen name. If a required destination is missing from the contract, stop and report the missing contract field; do not invent a destination.

Treat every screen in this flow as one shared transaction. Reuse the same fare difference, fixed fees, selected seat/add-on prices, tax, and grand total wherever they appear. The cost-review total and payment amount must match exactly; calculate the total from its displayed line items instead of inventing a separate payment amount. Keep the selected flight, seat, and add-ons consistent across the flow. Prefer explicit BA numbers; when BA supplied no numbers, choose one coherent sample calculation and repeat it unchanged on every relevant screen.

UX guidelines for this screen (UI/UX knowledge base):
{{ux}}

The approved screen payload is the boundary. Render only its default fields, content, and actions. `sections` and `actions` describe required components and behavior; they are not necessarily literal copy. Use concise, natural user-facing labels for controls, and print text verbatim only when it appears in `must_show` (which comes from explicit `visible_copy`). Treat `default_actions` as the exhaustive allowlist for interactive controls: do not add convenience actions, QR scanners, icon buttons, or clickable affordances unless that action is explicitly approved. Never expose specification prose as a label, button, or paragraph. Do not add conditional errors, warnings, success/loading variants, state panels, state controls, or messages from behavioral notes. Do not add unsupported controls, policy/support/security claims, identifiers, or factual copy. For inputs, render one visible label and one placeholder source; never place an absolutely positioned overlay/span that repeats the input's placeholder. If the approved visible copy includes a placeholder, keep it as the native `placeholder` attribute and use a distinct approved field label. Keep the default UI visible in plain HTML on first paint; do not hide default content behind `x-show`, `x-cloak`, collapsed content, or a state-dependent Alpine expression. Do not hardcode a state that occurs only after an interaction. Preserve every required outer scaffold and its required classes; do not delete or replace a required `min-h-screen`, flex-column wrapper, content region, or footer merely to reduce whitespace. Use that scaffold deliberately: constrain the screen to its normal app viewport, give the main content sibling `flex-1 min-h-0 overflow-y-auto` (or equivalent bounded scrolling), and keep the action footer as a separate `flex-none` sibling with safe-area spacing so it never overlays content. For short content, group the title, task fields, and primary action compactly and center that group within the available content area when the scaffold allows; do not leave a large accidental void between related content and the footer. For long content, keep the content top-aligned and independently scrollable, and ensure the final field/card can scroll fully above the footer. Do not add spacer elements or use `justify-between` to manufacture empty space. Use consistent 16–24px section gaps, keep related labels/fields/actions on a shared alignment axis, and center the overall content column with `mx-auto`/`max-w` while choosing left- or center-aligned text intentionally for the screen archetype. Preserve at least 48px hit areas for interactive controls. Do not enlarge cards or shrink controls/text to force everything above the fold. For a selected illustration, use the supplied asset token as a separate hero/background layer only when the screen's `visual_asset_role` is `hero` or `background`; never use it as a logo, avatar, badge, or header mark. Use only the option's color and typography tokens.

Global screen-title alignment rule: center the primary screen title and any directly associated subtitle or introductory copy within the screen content column across all screen archetypes. Keep navigation actions in their established positions; keep body copy, form labels, inputs, table/list data, and other task content aligned for scanning (normally left-aligned). Only an explicit user instruction may override the centered primary-title rule. Apply this consistently without hardcoding specific screen names or title text.


{{reference}}
