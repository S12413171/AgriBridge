import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR / "evaluation"))
import evaluate_real_world as evaluation


class TensorValues:
    def __init__(self, values):
        self.values = values

    def cpu(self):
        return self

    def tolist(self):
        return self.values


class FakeModel:
    def predict(self, **_kwargs):
        boxes = type("Boxes", (), {
            "xyxy": TensorValues([[1, 1, 8, 8]]),
            "cls": TensorValues([12]),
            "conf": TensorValues([0.9]),
        })()
        return [type("Result", (), {"boxes": boxes})()]


class RealWorldEvaluationTests(unittest.TestCase):
    def test_hybrid_classification_uses_recorded_identity_evidence(self):
        case = {
            "gemini": {
                "available": True,
                "identity_status": "supported",
                "vegetables": ["Potato"],
                "image_suitable": True,
            },
            "declared_vegetable": "Potato",
        }
        prediction = {"vegetable": "Capsicum", "confidence": 0.77}
        self.assertEqual(
            evaluation.classify_hybrid(case, [prediction], 0.5),
            "inconsistent_vegetable_identity",
        )

    def test_unavailable_independent_validation_is_not_accepted(self):
        case = {"gemini": {"available": False}}
        prediction = {"vegetable": "Potato", "confidence": 0.95}
        self.assertEqual(
            evaluation.classify_hybrid(case, [prediction], 0.5),
            "independent_validation_unavailable",
        )

    def test_report_contains_detection_and_hybrid_metrics(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            Image.new("RGB", (10, 10), color="red").save(root / "potato.jpg", format="JPEG")
            case = {
                "image": Path("potato.jpg"),
                "expected_vegetables": ["Potato"],
                "declared_vegetable": "Potato",
                "unsupported": False,
                "ground_truth": [{
                    "class_name": "fresh_potato",
                    "bounding_box": [1, 1, 8, 8],
                }],
                "gemini": {
                    "available": True,
                    "identity_status": "supported",
                    "vegetables": ["Potato"],
                    "image_suitable": True,
                },
            }
            report = evaluation.evaluate_cases(
                [case],
                root,
                FakeModel(),
                confidence=0.25,
                image_size=640,
                iou_threshold=0.5,
                review_score_threshold=0.5,
            )

        self.assertEqual(report["metrics"]["per_class_detection"]["fresh_potato"]["precision"], 1.0)
        self.assertEqual(report["metrics"]["per_class_detection"]["fresh_potato"]["recall"], 1.0)
        self.assertEqual(report["metrics"]["hybrid_accepted_case_accuracy"], 1.0)
        self.assertEqual(report["metrics"]["overall_assessment_coverage"], 1.0)


if __name__ == "__main__":
    unittest.main()
