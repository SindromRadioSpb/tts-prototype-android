# Explicit row-only opt-out in learning archives

An optional, manifest-hashed property in the LPLP v2 quality/report.json is:

    {"required_row_only_indices":[0,2]}

Indices are zero-based **final learning table order indices**, not raw ASR segment IDs or display row numbers. The value must be an array of distinct safe integers in the inclusive range 0..rowCount-1. A malformed, duplicate or out-of-range item rejects the archive with MATERIAL_WORD_TIMING_OPT_OUT_INVALID. An empty array is equivalent to omission. Older archives without this property behave exactly as before. Informational uncertain_rows and raw quality_flags are not an opt-out contract; the agent must explicitly enumerate the final table indices.

The server derives its normal word-timing layer solely from actual ASR evidence and exact row/word-bounds validation. The opt-out can only suppress a row, including a row otherwise eligible on exact text match or recovered word evidence. It does not supply any text, source identity, word timing, row timing, audio review, or authorization. The selected rows retain unchanged caption intervals and playback (where valid), with no word karaoke. Other rows are unaffected. Published source_meta.word_timing_excluded_rows records the sorted exclusions, and automatic word-timing backfill respects them. No claim of verified speech is implied.

For uncertain ASR or subtitle-only lexical evidence, prefer this explicit opt-out over fake word timings. Do not use it to bypass source binding, rights, editorial lease, raw archive verification, or any structural requirements.
