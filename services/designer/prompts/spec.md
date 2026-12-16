Write the UI specification and the art direction for the confirmed screens. The user reviews it before any screen is built.

## Art direction (`design`)
Follow the design skill below to decide a distinctive, subject-specific direction. Ground it in the product profile retrieved from the UI/UX knowledge base (a reference, not an order — adapt it to this brief).
- `mood`: 2 sentences on personality, density and where the one bold move is.
- `palette`: hex values for primary, primary_foreground, background, foreground, surface, muted, muted_foreground, border, accent, success, warning, destructive. Text on its background ≥ 4.5:1. {{palette_rule}}
- `heading_font`, `body_font`: Google Fonts families (one family is fine); `density`.
- `radius` must be exactly one of `none`, `sm`, `md`, `lg`, `xl`, or `2xl`. Do not emit `full`; use `2xl` for the roundest supported design direction. Individual pill buttons and circular avatars can still use fully rounded component styling in their screen markup.
- `do` / `dont`: up to 6 concrete rules each, specific to this product.

Product profile:
{{profile}}

Design skill:
{{skill}}

Required screen design knowledge (follow these rules):
{{design_rules}}

## Screens
For each `screens[]` item, create only the initial/default UI contract:
- `id`, `name`, `platform`, `purpose`, `layout`, default-only `sections`, `data`, `must_show`, `navigation`, `source_ui_ids`, `visual_asset_role`, and a default-layout-only `ux_query`.
- `media_slots`: up to four optional image placements, each with `id`, `purpose`, `query`, `subject_terms`, `orientation`, and `alt`. Add one only when real photography materially helps explain an approved region; ground its query in the approved screen content and keep it to 2–5 concise English subject/category keywords. When a screen displays a list or grid of peer items that call for photography (including distinct category or state variants shown together on the screen), declare a distinct `media_slot` (with its own specific `query`, `subject_terms`, `orientation`, and `alt`) for every visible photo-bearing item up to the four-slot limit—never declare only one slot for the first or active item, and never carry over a smaller slot count from a style preview when the feature screen needs more visible photo-bearing items. Each entry in `subject_terms` must be a concise 1–2 word core subject noun or noun phrase (omitting container/presentation nouns or decorative adjectives such as mood, lighting, or style words—keep those in `query` instead) because every core word in an entry must match the photo metadata; list 2–4 concrete equivalent terms as separate entries in `subject_terms`. Leave it empty for screens where photos would be decorative or misleading. Never create a new UI region solely to fit an image.
- Treat `content_outline` as semantic descriptions of regions/components, not strings to print. Use only `visible_copy` as exact user-facing text; `must_show` contains only those exact strings. Use `default_actions` as the approved control/action inventory, translating its intent into concise user-facing labels where no exact text was supplied.
- Copy the approved screen's structured `navigation` destination IDs exactly into `screens[].navigation`. This field is the contract for required prototype links; do not infer target IDs from button labels, action prose, or screen names. Keep it empty only when the approved source explicitly has no in-feature destinations.
- Do not put state fields, conditional copy/actions, state rules, triggers, conditional regions, or state scenarios inside a `screens[]` item.

`state_specs` is maintained separately by the BA workflow. Leave it empty in this response; do not infer or generate state data from the default brief. The backend preserves the BA's separate state references. The screen builder receives `screens[]` only and never receives `state_specs`.

Use the confirmed default screen-level content in the brief as the source of truth for the screen build. Preserve state and conditional data only as reference metadata for later use. Suggestions become requirements only after the user confirms them. Do not reintroduce unresolved options or invent extra authentication methods, links, device controls, or product behavior.

Keep the product screen a normal app screen at its approved platform and viewport. Build only the initial/default view; exclude conditional branches, loading/error/success variants, and QA simulators from its markup. Navigation to another task is another screen. Use responsive flow and scrolling for long forms, with a non-overlapping action area. Do not enlarge cards, add unrelated sections, or shrink controls/text just to display more content at once.

User-selected visual direction: {{style_selection}}
Selected visual contract (authoritative for preview and final screens): {{visual_contract}}
Apply this contract consistently across screens. Preserve its exact palette, font pair, radius, density, composition language, surfaces, shape language, and `background_treatment` unless an imported design system is authoritative. Do not substitute a different style from the product profile when the user selected a style.
For each screen, set `visual_asset_role` to `hero` or `background` only when the selected local illustration supports that task; otherwise set `none`. The selected illustration is decorative and must never replace the wordmark. Images are supplied only through backend-selected `media_slots` tokens or user-provided/local assets; never create remote image URLs yourself.

Design system: {{design_system}}

Brief: {{brief}}

Feedback on the previous specification (apply it, keep the rest): {{feedback}}

Source (BA package, attachments, conversation):
{{context}}
