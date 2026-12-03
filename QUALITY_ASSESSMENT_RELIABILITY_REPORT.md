# AgriBridge Quality Assessment Reliability Report

## 1. Findings and root-cause confidence

The local FastAPI service resolves and loads `models/vegqual/best.pt` by default. A local FastAPI `TestClient` startup loaded that file successfully. Its size is 5,509,658 bytes and its SHA-256 is `5fcf33a00933e9fba4caa3718a49d81ce19abc66e725529a6b5c55aaf02799a2`.

The checkpoint's embedded names match the backend's strict 14-class map exactly:

| IDs | Embedded labels |
| --- | --- |
| 0–6 | `defected_Potato`, `defected_bitter_gourd`, `defected_brinjal`, `defected_capsicum`, `defected_onion`, `defected_pointed_gourd`, `defected_tomato` |
| 7–13 | `fresh_bitter_gourd`, `fresh_brinjal`, `fresh_capsicum`, `fresh_onion`, `fresh_pointed_gourd`, `fresh_potato`, `fresh_tomato` |

Class 12 maps to fresh Potato and class 9 maps to fresh Capsicum. FastAPI rejects a checkpoint with any other mapping. The web UI displays the returned detection labels and does not apply a second class-ID-to-vegetable mapping. No class-order or frontend relabelling defect was found.

An actual local inference compared raw Ultralytics output with the FastAPI response for the repository's `public/images/potatoes.jpg` asset. Both returned zero detections, and the raw/API results matched exactly. This is evidence of a no-detection failure on that one site image, not an independent evaluation sample and not a reproduction of the reported false positive.

The exact potato photograph from the report was not supplied. Therefore it is not possible to confirm whether its capsicum label came from a class-ID mapping error or from the model's own class-9 prediction. Given the verified mapping and UI path, a genuine class-9 output would originate in the model inference rather than a downstream relabelling bug.

No original training/validation dataset YAML or dataset image collection was found in the repository. The intended production `QUALITY_MODEL_PATH` environment override cannot be confirmed from this local inspection; the tested service process used the default `models/vegqual/best.pt`.

## 2. Inference and preprocessing verification

- FastAPI loads the configured weights once at startup and checks all embedded class names against `CLASS_NAMES`.
- The local service ran on CPU. `QUALITY_CONFIDENCE_THRESHOLD` defaults to `0.25`; `QUALITY_IMAGE_SIZE` defaults to `640`.
- The service does not pass an IoU override. The installed Ultralytics predictor reported its default IoU threshold as `0.7`.
- The Next.js quality routes now validate and normalize an image into an orientation-corrected JPEG before sending the same normalized pixels to YOLO and Gemini. The original upload bytes remain the proof/evidence hash input.
- FastAPI applies EXIF orientation, converts to RGB, and returns the dimensions of the oriented inference input. The quality UI overlays boxes using those response dimensions.
- Unknown class IDs and inconsistent model detection tensors now fail explicitly instead of being silently dropped.
- In the actual local potato-image comparison, raw YOLO and FastAPI returned zero detections at confidence `0.25`, image size `640`, and IoU `0.7`.

Model confidence values remain raw detector scores. They are not calibrated probabilities that a class prediction is correct.

## 3. Hybrid assessment implementation

The existing server-only Gemini utility (`generateTextWithImage`) and configured Gemini generation model are reused. The multimodal prompt asks only for conservative produce identity, image suitability, visible damage, and uncertainty observations. It treats image text as untrusted, forbids grades, safety certifications, weight, or confidence claims, uses a strict JSON response schema, and bounds output fields.

The API combines those observations with the unmodified YOLO detections. Gemini never changes a class label, bounding box, or detector confidence. The combined response includes:

- Farmer-declared vegetable, when provided.
- Gemini visual identification and visible observations.
- Original YOLO detections and scores.
- Explicit status and recommended next action.
- `automated_grade_authoritative: false` for every status.

The statuses are `consistent_assessment`, `inconsistent_vegetable_identity`, `low_confidence_assessment`, `unsupported_vegetable`, `insufficient_detections`, `image_unsuitable`, `independent_validation_unavailable`, and `manual_review_required`.

The preliminary detector-score review trigger is `0.5`. It is only a manual-review trigger, not a validated accuracy threshold; it must be calibrated against the independent evaluation set before being treated as a production operating point. Agreement between models remains advisory, not proof.

Gemini timeout, quota, credentials, connectivity, malformed response, and other service failures become the explicit `independent_validation_unavailable` status. The result is not described as independently validated.

## 4. Integrity and authorization safeguards

- Farmer listing assessment proofs are signed only for `consistent_assessment`. Proofs are bound to the authenticated user, original image hash, and `farmer_listing` purpose. Inventory verification also checks that the assessed YOLO/Gemini identities match the actual listing crop.
- Inconsistent, unsupported, low-confidence, unsuitable, no-detection, and unavailable results cannot be attached as automated farmer-listing quality assessments. A farmer may still create a normal listing with the existing manual product fields.
- Administrator verification uses a distinct `admin_verification` proof purpose. Non-consistent raw YOLO/Gemini results can be retained as evidence, explicitly marked `automated_summary_authoritative: false`; they do not approve or reject a consignment.
- If YOLO assessment is unavailable for an administrator, the physical verification path can still continue with its existing required image, observed identity, measured quantity, GPS, manual inspection notes, remarks, and administrator decision. The route stores a `manual-review-only` marker, not fabricated model output.
- Admin verification still requires physical identity/quantity checks and manual notes. Gemini cannot infer weight, certify food safety, approve consignments, or override administrator verification.
- Farmer UI hides automated count/freshness summaries for non-consistent results and always labels displayed scores as advisory. Admin UI shows explicit status and the raw YOLO detections without presenting a quality summary as confirmed. Marketplace disclosures state that stored detections are advisory and do not retain independent-validation status.

No database migration was created or applied. Existing migrations 001–019 are unchanged. Existing JSON evidence can retain administrator status fields; farmer product assessments are persisted only after consistency checks. Marketplace presentation stays explicitly advisory because the existing farmer assessment table does not persist the hybrid status.

## 5. Changed files

- `python-services/veg-quality/main.py`
- `python-services/veg-quality/tests/test_main.py`
- `python-services/veg-quality/evaluation/evaluate_real_world.py`
- `python-services/veg-quality/evaluation/README.md`
- `python-services/veg-quality/tests/test_evaluate_real_world.py`
- `python-services/veg-quality/README.md`
- `package.json`
- `scripts/quality-assessment.test.mjs`
- `scripts/farmer-workflow.test.mjs`
- `src/types/quality.ts`
- `src/lib/ai/assistant-image.ts`
- `src/lib/quality/hybrid-assessment.ts`
- `src/lib/quality/proof.ts`
- `src/app/api/quality/predict/route.ts`
- `src/app/api/logistics/verification-assessment/route.ts`
- `src/app/api/logistics/verifications/route.ts`
- `src/app/api/inventory/route.ts`
- `src/components/quality/quality-assessment.tsx`
- `src/components/logistics/consignment-verification.tsx`
- `src/app/farmer/products/page.tsx`
- `src/app/marketplace/page.tsx`

## 6. Independent evaluation and retraining

The reproducible CPU evaluation runner is `python-services/veg-quality/evaluation/evaluate_real_world.py`. Its README defines a JSONL manifest for manually labelled independent images and actual recorded Gemini observations. It reports per-class detection precision/recall, identity confusion, freshness/defective results on identity-matched boxes, incorrect confident detections, no-detection rate, unsupported false acceptance, hybrid rejection, accepted-case accuracy, and assessment coverage. It does not call Gemini or consume API quota.

No independently sourced and manually labelled evaluation images are currently present. Consequently, no per-class, hybrid, or aggregate real-world metrics are reported. The one available website potato image is not used to claim evaluation metrics.

Retraining is not yet justified by a measurable failure breakdown. Preserve the current weights; first collect the reported false-positive image and independently labelled examples for all seven supported vegetables, fresh/defective conditions, varied capture conditions, mixed produce, and unsupported produce. Use the evaluation results to identify class confusion versus missed detections before deciding whether targeted data expansion and fine-tuning are warranted.

## 7. Validation results

### Actual local inference

- FastAPI loaded the local `best.pt` weights and class mapping.
- Raw Ultralytics output and FastAPI output for `public/images/potatoes.jpg` matched exactly: zero detections.
- No Gemini API request, hosted database write, migration, or model training was performed.

### Mocked and automated checks

- Hybrid assessment tests: **9 passed**, including correct Potato mapping, Potato/Capsicum disagreement, unsupported produce, no detections, low scores, mixed produce, image suitability, Gemini timeout/quota, malformed class mapping, and inconsistent YOLO summary rejection.
- Vegetable-quality Python tests: **24 passed**.
- Demand forecasting Python tests: **4 passed**.
- Route optimization Python tests: **5 passed**.
- Farmer workflow/proof tests: **9 passed**.
- Marketplace tests: **11 passed**.
- Logistics tests: **18 passed**.
- AI foundation tests: **4 passed**.
- Assistant tests: **15 passed**.
- Upload validation tests: **3 passed**.
- TypeScript `npx tsc --noEmit`: passed.
- Targeted ESLint on changed application files: passed.
- `npm run build`: passed.
- Evaluation runner `--help`: passed.

Gemini behavior is unit-tested with mocked timeout/quota and response values; actual Gemini image validation has not been exercised. The evaluation runner has unit tests with mocked YOLO output; it has not been run against an independent labelled dataset.

## 8. Readiness and remaining limitations

The implementation and safeguards build and pass local tests. The reported false-positive photograph remains unverified, Gemini has not been live-tested, the review score trigger is provisional, and independent real-world metrics are unavailable. Production quality claims should remain advisory until the independent evaluation set is labelled and measured. No migration approval is required for this implementation.
