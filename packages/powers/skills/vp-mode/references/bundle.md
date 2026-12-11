# Bundle Measurement and Compose Order

## Measurement method

The bundle may contain at most 20 instructions and at most 64,000 UTF-8 bytes. Measure the sum of the UTF-8 byte lengths of each selected instruction's `content` after profile filtering, active-alternative substitution, and inclusion of all mandatory and transitive dependencies. The limit excludes `tag_dictionary`, JSON syntax, instruction metadata, execution context, and text-rendered obligation prose. On overflow, return `CATALOG_BUNDLE_LIMIT_EXCEEDED`; reject the whole bundle and do not return partial results or trim mandatory and transitive dependencies. This enforces SR-58 and AC-26.

## Compose order

Inspect the returned plain text as source bodies in compose order, followed only by nonempty applicability and artifact obligations not already present in each body. Verify those exact obligations against the requested target and proof. Treat this compose-backed result as the retrieval output; do not paraphrase, translate, or claim proof that was not completed.

## Obligation rendering

Apply these reasoning rules to the actual request:
PR routing cases live in `references/examples.md`; they are not restated here.

Translation and combination rules live in `references/examples.md`; they are not restated here.

## Form, materialize, fallback

These rules live in SKILL.md (Form and materialize work); this reference owns only measurement and compose order.