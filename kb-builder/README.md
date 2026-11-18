# Finnish taxi-driver exam – knowledge base

Built 2026-11-03 by `tools/build_kb.py` from the Finnish originals in `originals/` (unchanged).

## How an agent uses it
1. Read `index.md`. Choose rows for the requested area (1–5) with `use = yes`.
2. Open only those files in `text/`. Each file includes source type, version, effective date, URL and status metadata.
3. Treat the corpus as the primary source, not proof that its contents are complete or current. Model training can be stale, especially for recent Finnish taxi and traffic amendments.
4. If a relevant item is missing or may have changed, research the current official Finlex or Traficom source. Open the source itself, verify its wording and effective date, and cite a short verbatim quote (< 15 words). Never rely on model memory or a search-result snippet for current legal rules.
5. Return corpus path citations for corpus text. The app checks corpus quotes against the supplied document and fills its metadata. For external official material, include its title, URL, version/effective date and exact quote; the app marks it for admin verification before acceptance. If an official source cannot be verified, report a source gap rather than guessing.
6. Generate the English translation, grammar breakdowns, examples and rationales together with each question so the complete learning item can be reviewed and saved uniformly.

The app's runtime model has no web browser. To make newly researched official material reliably available to app generation, add it to `text/`, add an eligible row to `index.md`, and preserve its source/version/effective-date metadata.

## Source types
- `law` / `regulation`: authoritative. Questions may state these as obligations.
- `supporting_not_law` (Perustelumuistio): explanatory, non-binding. May support a question but must never be presented as a legal obligation.
- `kommenttikooste`: not a question source.
- `use = blueprint-only`: exam format and scoring; handled in code, not as question content.

## Rules
- Use only rows marked `use_for_questions: yes`; laws/regulations must be `in_force`, while `supporting_not_law` is context only. Skip `repealed`, `language_mismatch`, drafts, blueprint-only material and anything marked EXCLUDED in `note`.
- Where nothing here supports a point, see `missing_sources.md` and seek a current official source first. Suitable practical non-legal gaps may be labeled `general_knowledge` for human review; never state them as legal obligations.
- Rebuild after any source change: replace the file in `originals/`, update the section lists in `tools/build_kb.py`, run it.
- Quote checking ignores case, line breaks and hyphenation breaks.
