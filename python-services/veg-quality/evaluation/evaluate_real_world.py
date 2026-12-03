from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
import main

REVIEW_SCORE_THRESHOLD = 0.5
GEMINI_STATUSES = {"supported", "unsupported", "uncertain", "mixed"}


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Evaluate the trained quality model on an independently labelled real-world image set."
    )
    parser.add_argument("--manifest", type=Path, required=True, help="UTF-8 JSONL labels and Gemini observations.")
    parser.add_argument("--images-root", type=Path, required=True, help="Directory containing independent evaluation images.")
    parser.add_argument("--weights", type=Path, default=main.project_root() / "models" / "vegqual" / "best.pt")
    parser.add_argument("--output", type=Path, help="Optional path for the JSON metrics and per-image predictions.")
    parser.add_argument("--confidence", type=float, default=0.25)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--iou", type=float, default=0.5, help="Ground-truth box matching IoU threshold.")
    parser.add_argument("--review-score-threshold", type=float, default=REVIEW_SCORE_THRESHOLD)
    return parser.parse_args()


def normalized_key(value: str) -> str | None:
    compact = "".join(character for character in value.lower() if character.isalpha())
    aliases = {
        "potato": "Potato",
        "potatoes": "Potato",
        "bittergourd": "Bitter Gourd",
        "karela": "Bitter Gourd",
        "brinjal": "Brinjal",
        "eggplant": "Brinjal",
        "aubergine": "Brinjal",
        "capsicum": "Capsicum",
        "bellpepper": "Capsicum",
        "sweetpepper": "Capsicum",
        "onion": "Onion",
        "onions": "Onion",
        "pointedgourd": "Pointed Gourd",
        "parwal": "Pointed Gourd",
        "tomato": "Tomato",
        "tomatoes": "Tomato",
    }
    return aliases.get(compact)


def validate_case(value: Any, line_number: int) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"Manifest line {line_number} must be a JSON object.")
    image = value.get("image")
    expected = value.get("expected_vegetables")
    ground_truth = value.get("ground_truth")
    gemini = value.get("gemini")
    if not isinstance(image, str) or not image.strip():
        raise ValueError(f"Manifest line {line_number} requires a relative image path.")
    relative = Path(image)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError(f"Manifest line {line_number} image path must stay under --images-root.")
    if not isinstance(expected, list) or not all(isinstance(item, str) for item in expected):
        raise ValueError(f"Manifest line {line_number} requires expected_vegetables as a string array.")
    if any(normalized_key(item) is None for item in expected):
        raise ValueError(f"Manifest line {line_number} contains an unsupported expected vegetable label.")
    if ground_truth is not None and not isinstance(ground_truth, list):
        raise ValueError(f"Manifest line {line_number} ground_truth must be a list or null.")
    if isinstance(ground_truth, list):
        for box in ground_truth:
            if not isinstance(box, dict) or box.get("class_name") not in main.CLASS_NAMES.values():
                raise ValueError(f"Manifest line {line_number} contains an invalid ground-truth class_name.")
            coordinates = box.get("bounding_box")
            if (
                not isinstance(coordinates, list)
                or len(coordinates) != 4
                or not all(isinstance(item, (int, float)) for item in coordinates)
            ):
                raise ValueError(f"Manifest line {line_number} ground-truth boxes need four numeric coordinates.")
    if not isinstance(gemini, dict) or not isinstance(gemini.get("available"), bool):
        raise ValueError(f"Manifest line {line_number} requires gemini.available from the hybrid assessment response.")
    if gemini["available"]:
        if gemini.get("identity_status") not in GEMINI_STATUSES:
            raise ValueError(f"Manifest line {line_number} has an invalid Gemini identity_status.")
        if not isinstance(gemini.get("vegetables"), list) or not all(
            isinstance(item, str) and normalized_key(item) for item in gemini["vegetables"]
        ):
            raise ValueError(f"Manifest line {line_number} Gemini vegetables must be supported labels.")
        if not isinstance(gemini.get("image_suitable"), bool):
            raise ValueError(f"Manifest line {line_number} requires Gemini image_suitable.")
    return {
        **value,
        "image": relative,
        "expected_vegetables": sorted({normalized_key(item) for item in expected}),
    }


def read_manifest(path: Path) -> list[dict[str, Any]]:
    cases = []
    with path.open(encoding="utf-8") as manifest:
        for line_number, line in enumerate(manifest, start=1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"Manifest line {line_number} is not valid JSON: {error.msg}") from error
            cases.append(validate_case(record, line_number))
    if not cases:
        raise ValueError("No evaluation cases were supplied; metrics cannot be calculated.")
    return cases


def box_iou(left: list[float] | dict[str, float], right: list[float] | dict[str, float]) -> float:
    if isinstance(left, dict):
        left = [left[key] for key in ("x1", "y1", "x2", "y2")]
    if isinstance(right, dict):
        right = [right[key] for key in ("x1", "y1", "x2", "y2")]
    x1 = max(left[0], right[0])
    y1 = max(left[1], right[1])
    x2 = min(left[2], right[2])
    y2 = min(left[3], right[3])
    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    left_area = max(0.0, left[2] - left[0]) * max(0.0, left[3] - left[1])
    right_area = max(0.0, right[2] - right[0]) * max(0.0, right[3] - right[1])
    union = left_area + right_area - intersection
    return intersection / union if union else 0.0


def matched_boxes(
    truth: list[dict[str, Any]],
    predictions: list[dict[str, Any]],
    threshold: float,
    require_condition: bool,
) -> tuple[list[tuple[dict[str, Any], dict[str, Any]]], list[int], list[int]]:
    available_truth = set(range(len(truth)))
    matches = []
    unmatched_predictions = []
    for prediction_index, prediction in sorted(
        enumerate(predictions), key=lambda item: item[1]["confidence"], reverse=True
    ):
        candidates = [
            (box_iou(prediction["bounding_box"], truth[index]["bounding_box"]), index)
            for index in available_truth
            if prediction["vegetable"] == truth[index]["vegetable"]
            and (not require_condition or prediction["condition"] == truth[index]["condition"])
        ]
        best_iou, best_index = max(candidates, default=(0.0, -1))
        if best_iou >= threshold:
            matches.append((truth[best_index], prediction))
            available_truth.remove(best_index)
        else:
            unmatched_predictions.append(prediction_index)
    return matches, sorted(available_truth), unmatched_predictions


def classify_hybrid(
    case: dict[str, Any],
    predictions: list[dict[str, Any]],
    review_score_threshold: float,
) -> str:
    gemini = case["gemini"]
    if not gemini["available"]:
        return "independent_validation_unavailable"
    if not gemini["image_suitable"]:
        return "image_unsuitable"

    declared = case.get("declared_vegetable")
    declared_key = normalized_key(declared) if isinstance(declared, str) and declared.strip() else None
    if declared and declared_key is None or gemini["identity_status"] == "unsupported":
        return "unsupported_vegetable"
    if not predictions:
        return "insufficient_detections"

    yolo_keys = sorted({prediction["vegetable"] for prediction in predictions})
    gemini_keys = sorted({normalized_key(value) for value in gemini["vegetables"]})
    declared_conflict = declared_key is not None and any(key != declared_key for key in yolo_keys)
    gemini_conflict = gemini["identity_status"] == "supported" and yolo_keys != gemini_keys
    mixed_conflict = gemini["identity_status"] == "mixed" and len(yolo_keys) < 2
    if declared_conflict or gemini_conflict or mixed_conflict:
        return "inconsistent_vegetable_identity"
    if max(prediction["confidence"] for prediction in predictions) < review_score_threshold \
            or gemini["identity_status"] == "uncertain":
        return "low_confidence_assessment"
    if len(yolo_keys) > 1 or len(gemini_keys) > 1 or gemini["identity_status"] == "mixed":
        return "manual_review_required"
    return "consistent_assessment"


def identity_label(expected: list[str]) -> str:
    if not expected:
        return "unsupported"
    if len(expected) > 1:
        return "mixed"
    return expected[0]


def identity_prediction(predictions: list[dict[str, Any]]) -> str:
    if not predictions:
        return "no_detection"
    return max(predictions, key=lambda prediction: prediction["confidence"])["vegetable"]


def rate(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def evaluate_cases(
    cases: list[dict[str, Any]],
    image_root: Path,
    model: Any,
    confidence: float,
    image_size: int,
    iou_threshold: float,
    review_score_threshold: float,
) -> dict[str, Any]:
    class_counts = {
        class_name: {"true_positive": 0, "false_positive": 0, "false_negative": 0}
        for class_name in main.CLASS_NAMES.values()
    }
    condition_matrix = {"fresh": {"fresh": 0, "defective": 0}, "defective": {"fresh": 0, "defective": 0}}
    identity_matrix: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    evaluated = []
    box_annotated_images = 0
    no_detection_count = 0
    incorrect_confident_count = 0
    false_positive_detection_count = 0
    unsupported_cases = 0
    unsupported_accepted = 0
    hybrid_rejected = 0
    accepted_count = 0
    accepted_correct = 0

    for case in cases:
        image_path = (image_root / case["image"]).resolve()
        if image_root.resolve() not in image_path.parents:
            raise ValueError(f"Image path escapes --images-root: {case['image']}")
        if not image_path.is_file():
            raise ValueError(f"Evaluation image does not exist: {image_path}")
        image, width, height = main.decode_image(image_path.read_bytes())
        predictions = main.run_prediction(model, image, confidence, image_size)
        assessment_status = classify_hybrid(case, predictions, review_score_threshold)
        expected = case["expected_vegetables"]
        predicted_set = sorted({prediction["vegetable"] for prediction in predictions})
        accepted = assessment_status == "consistent_assessment"
        if accepted:
            accepted_count += 1
            if predicted_set == expected:
                accepted_correct += 1
        else:
            hybrid_rejected += 1
        if case.get("unsupported") is True:
            unsupported_cases += 1
            if accepted:
                unsupported_accepted += 1
        if not predictions:
            no_detection_count += 1
        identity_matrix[identity_label(expected)][identity_prediction(predictions)] += 1

        ground_truth = case.get("ground_truth")
        if ground_truth is not None:
            box_annotated_images += 1
            truth = [
                {
                    "class_name": item["class_name"],
                    "vegetable": main.VEGETABLE_LABELS[main.vegetable_key(item["class_name"])],
                    "condition": "fresh" if item["class_name"].startswith("fresh_") else "defective",
                    "bounding_box": [float(value) for value in item["bounding_box"]],
                }
                for item in ground_truth
            ]
            exact_matches, missed_truth, missed_predictions = matched_boxes(
                truth, predictions, iou_threshold, require_condition=True
            )
            for expected_box, predicted_box in exact_matches:
                class_counts[expected_box["class_name"]]["true_positive"] += 1
            for index in missed_truth:
                class_counts[truth[index]["class_name"]]["false_negative"] += 1
            for index in missed_predictions:
                prediction = predictions[index]
                class_counts[prediction["class_name"]]["false_positive"] += 1
                false_positive_detection_count += 1
                if prediction["confidence"] >= review_score_threshold:
                    incorrect_confident_count += 1
            identity_matches, _, _ = matched_boxes(
                truth, predictions, iou_threshold, require_condition=False
            )
            for expected_box, predicted_box in identity_matches:
                condition_matrix[expected_box["condition"]][predicted_box["condition"]] += 1

        evaluated.append({
            "image": case["image"].as_posix(),
            "image_dimensions": [width, height],
            "expected_vegetables": expected,
            "yolo_detections": predictions,
            "gemini": case["gemini"],
            "assessment_status": assessment_status,
            "automated_assessment_accepted": accepted,
            "ground_truth_boxes_available": ground_truth is not None,
        })

    detection_metrics = {}
    for class_name, counts in class_counts.items():
        detection_metrics[class_name] = {
            **counts,
            "precision": rate(counts["true_positive"], counts["true_positive"] + counts["false_positive"]),
            "recall": rate(counts["true_positive"], counts["true_positive"] + counts["false_negative"]),
        }

    hybrid_accepted_accuracy = rate(accepted_correct, accepted_count)
    identity_rows = {label: dict(columns) for label, columns in sorted(identity_matrix.items())}
    return {
        "dataset": {
            "images": len(cases),
            "box_annotated_images": box_annotated_images,
            "unannotated_box_images": len(cases) - box_annotated_images,
        },
        "settings": {
            "confidence_threshold": confidence,
            "inference_image_size": image_size,
            "box_matching_iou_threshold": iou_threshold,
            "provisional_review_score_threshold": review_score_threshold,
        },
        "metrics": {
            "per_class_detection": detection_metrics,
            "vegetable_identity_confusion_matrix": identity_rows,
            "fresh_defective_on_identity_matched_boxes": condition_matrix,
            "fresh_defective_accuracy": rate(
                condition_matrix["fresh"]["fresh"] + condition_matrix["defective"]["defective"],
                sum(sum(values.values()) for values in condition_matrix.values()),
            ),
            "incorrect_confident_detections": incorrect_confident_count,
            "false_positive_detections_on_box_annotated_images": false_positive_detection_count,
            "no_detection_rate": rate(no_detection_count, len(cases)),
            "unsupported_image_false_acceptance_rate": rate(unsupported_accepted, unsupported_cases),
            "unsupported_images": unsupported_cases,
            "hybrid_rejection_rate": rate(hybrid_rejected, len(cases)),
            "hybrid_accepted_case_accuracy": hybrid_accepted_accuracy,
            "hybrid_accepted_cases": accepted_count,
            "overall_assessment_coverage": rate(accepted_count, len(cases)),
        },
        "per_image": evaluated,
    }


def main_cli() -> int:
    args = parse_arguments()
    for name, value in (
        ("confidence", args.confidence),
        ("iou", args.iou),
        ("review-score-threshold", args.review_score_threshold),
    ):
        if not 0 <= value <= 1:
            raise SystemExit(f"--{name} must be between 0 and 1.")
    if args.imgsz < 32 or args.imgsz > 4096:
        raise SystemExit("--imgsz must be from 32 through 4096.")

    try:
        cases = read_manifest(args.manifest)
        model = main.load_model() if args.weights.resolve() == main.model_path() else load_weights(args.weights)
        report = evaluate_cases(
            cases,
            args.images_root,
            model,
            args.confidence,
            args.imgsz,
            args.iou,
            args.review_score_threshold,
        )
    except (OSError, ValueError, RuntimeError, main.HTTPException) as error:
        raise SystemExit(str(error)) from error

    report["model"] = {
        "weights": str(args.weights.resolve()),
        "names": main.normalized_names(model.names),
    }
    serialized = json.dumps(report, indent=2, ensure_ascii=False)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(serialized + "\n", encoding="utf-8")
    print(serialized)
    return 0


def load_weights(weights: Path) -> Any:
    from ultralytics import YOLO

    if not weights.is_file():
        raise FileNotFoundError(f"Model weights do not exist: {weights}")
    model = YOLO(str(weights), task="detect")
    if main.normalized_names(model.names) != main.CLASS_NAMES:
        raise RuntimeError("Model class mapping does not match the quality service.")
    model.to("cpu")
    return model


if __name__ == "__main__":
    raise SystemExit(main_cli())
