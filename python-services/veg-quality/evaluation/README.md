# Independent real-world quality evaluation

This evaluation set is separate from all training and validation data. No independent, manually labelled evaluation images or original dataset YAML are present in this repository, so no real-world metrics are claimed.

Collect consented or appropriately licensed images across potato, tomato, onion, brinjal, capsicum, bitter gourd, pointed gourd, unsupported produce, fresh and defective examples, and varied varieties, backgrounds, lighting, and camera angles. Keep originals under a dedicated evaluation-only directory; do not copy them into training or validation folders. Have labels reviewed independently of the model predictions.

Create a UTF-8 JSON Lines manifest. Each record requires:

- `image`: relative image path under the supplied `--images-root`.
- `expected_vegetables`: manually verified supported vegetable labels; use an empty array for unsupported produce.
- `unsupported`: `true` for out-of-scope produce.
- `ground_truth`: `null` when boxes are unavailable, otherwise a list of `{ "class_name": "fresh_potato", "bounding_box": [x1, y1, x2, y2] }` entries. Use the exact 14 model class names.
- `declared_vegetable`: optional identity used in the real assessment.
- `gemini`: the actual independent validation result for the same image, with `available`, `identity_status`, `vegetables`, and `image_suitable`. Store only outputs generated for the evaluation image; do not invent observations.

Run from the repository root:

```powershell
python-services\veg-quality\.venv\Scripts\python.exe python-services\veg-quality\evaluation\evaluate_real_world.py `
  --manifest python-services\veg-quality\evaluation\real-world.jsonl `
  --images-root python-services\veg-quality\evaluation\images `
  --weights models\vegqual\best.pt `
  --output python-services\veg-quality\evaluation\results.json
```

The script runs the local trained weights on CPU, checks class-name compatibility, and reports per-class detection precision/recall at the configured box IoU, a per-image identity confusion matrix, fresh/defective results on identity-matched boxes, incorrect confident detections, no-detection rate, hybrid rejection, unsupported false acceptance, accepted-case accuracy, and assessment coverage. `ground_truth: null` cases are excluded from box metrics. The confidence-score review threshold defaults to `0.5` and is a provisional manual-review trigger, not a calibrated probability or accuracy claim.

The script consumes recorded Gemini observations instead of calling Gemini, so evaluation runs do not consume API quota. To measure hybrid performance, capture the actual `/api/quality/predict` result for every evaluation image, preserve its Gemini fields, and have a human independently verify ground truth before running the metrics.
