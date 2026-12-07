# ML-8B Live AGMARKNET Normalization Report

## Owner diagnostic results

All figures in this section were supplied by the owner from the successful live dry run. No live API requests were repeated for this targeted correction.

- 10 of 10 API requests succeeded.
- 181 rows fetched: 121 accepted, 50 excluded, 10 rejected.
- Zero missing rows, source conflicts, or truncated responses.
- All 10 rejected rows were the distinct source commodity `Little gourd(Kundru)`: five in the Bitter Gourd request and five in the Pointed Gourd request.

The complete gourd commodity-name distribution supplied by the owner was:

| Raw source commodity name | Rows per gourd request |
| --- | ---: |
| `Bitter gourd` | 11 |
| `Bottle gourd` | 10 |
| `Little gourd(Kundru)` | 5 |
| `Pointed gourd(Parval)` | 2 |

The diagnostic summary before this correction reported 50 excluded and 10 rejected. With the ten Little gourd records moved from rejected to known out-of-scope exclusions, the classification of the same 181 rows is **121 accepted, 60 excluded, 0 rejected**. This reconciliation only reclassifies the owner-reported ten records; it does not add observations or infer any unsampled counts.

## Targeted correction

`Little gourd(Kundru)` is now recognized as a distinct out-of-scope commodity. Commodity normalization collapses whitespace around parentheses, so `Little gourd(Kundru)`, `Little gourd (Kundru)`, and `Little gourd ( Kundru )` share the same out-of-scope classification. These records count toward `excluded_other_commodity`; they are not mapped to Bitter Gourd or Pointed Gourd and do not enter ingestion.

The existing exclusions for `Onion Green`, `Green Onion`, `Sweet Potato`, `Bottle Gourd`, and `Chilly Capsicum` remain unchanged. In particular, Chilly Capsicum remains unmapped because authoritative evidence establishing equivalence to Capsicum is still unavailable. The official DMI commodity list names Capsicum and Chilies separately but does not define Chilly Capsicum as a Capsicum alias. [Official DMI commodity list](https://agmarkonline.dmi.gov.in/writereaddata/DMI/manuals/checklist/list_of_248_commodities.pdf#page=3)

Parenthesis whitespace normalization for `Pointed gourd(Parval)` remains in place and resolves it to canonical Pointed Gourd. Original source names and source payloads remain preserved. Exact canonical matching, strict schema/location/date/price checks, conflict handling, dry-run safety, and unverified price units are unchanged. Migration 023 was not modified.

## Diagnostics

Diagnostic dry runs produce a complete exact raw commodity-name frequency distribution for every API request, independently of the bounded rejected-record samples:

```powershell
npm run market-prices:sync -- --dry-run --diagnostics
```

The distribution records source spellings separately, including punctuation and whitespace variants; missing or non-string commodity values have their own count. Diagnostic mode is restricted to dry run and does not create a Supabase client.

## Validation

- Focused normalization and synchronization tests: **26 passed, 0 failed** (`scripts/agmarknet.test.mjs`). This includes exact `Little gourd(Kundru)` and spacing variants, plus proof that these valid exclusions leave a zero-match request successful.
- CLI subprocess tests: **4 passed, 0 failed** (`scripts/market-price-cli.test.mjs`).
- TypeScript: **passed** (`npx tsc --noEmit`).
- Targeted ESLint: **passed** for the normalization/sync modules and the focused tests.
- No live request, hosted database write, migration, PostgreSQL validation, workflow activation, UI change, or model change was performed.

## Remaining limitation

The classification of Chilly Capsicum remains unverified against an authoritative AGMARKNET commodity mapping. It remains preserved as a distinct excluded commodity until such evidence is available.
