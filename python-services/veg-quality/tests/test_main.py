import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
import main


class TensorValues:
    def __init__(self, values):
        self.values = values

    def cpu(self):
        return self

    def tolist(self):
        return self.values


class FakeBoxes:
    def __init__(self, coordinates=None, class_ids=None, confidences=None):
        self.xyxy = TensorValues(coordinates or [])
        self.cls = TensorValues(class_ids or [])
        self.conf = TensorValues(confidences or [])


class FakeModel:
    names = main.CLASS_NAMES

    def __init__(self, boxes=None):
        self.boxes = boxes or FakeBoxes()

    def to(self, _device):
        return self

    def predict(self, **kwargs):
        return [type("Result", (), {"boxes": self.boxes})()]


class VegetableQualityTests(unittest.TestCase):
    def setUp(self):
        self.previous_token = os.environ.get("QUALITY_SERVICE_TOKEN")
        os.environ["QUALITY_SERVICE_TOKEN"] = "test-service-token-for-unit-tests-only-32bytes"
        self.client = TestClient(main.FastAPI())
        self.client.app.add_middleware(main.UploadSizeLimitMiddleware)
        self.client.app.state.model = FakeModel()
        self.client.app.get("/health")(main.health)
        self.client.app.get("/api/quality/classes", dependencies=[main.Depends(main.require_service_token)])(main.classes)
        self.client.app.post("/api/quality/predict", dependencies=[main.Depends(main.require_service_token)])(main.predict)
        self.client.__enter__()
        self.client.app.state.model = FakeModel()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        if self.previous_token is None:
            os.environ.pop("QUALITY_SERVICE_TOKEN", None)
        else:
            os.environ["QUALITY_SERVICE_TOKEN"] = self.previous_token

    @staticmethod
    def png_bytes():
        image = Image.new("RGB", (80, 60), color="green")
        stream = io.BytesIO()
        image.save(stream, format="PNG")
        return stream.getvalue()

    @staticmethod
    def gif_bytes():
        image = Image.new("RGB", (80, 60), color="green")
        stream = io.BytesIO()
        image.save(stream, format="GIF")
        return stream.getvalue()

    def headers(self):
        return {"X-Service-Token": "test-service-token-for-unit-tests-only-32bytes"}

    def test_health_endpoint(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "healthy")

    def test_health_is_unavailable_without_a_loaded_model(self):
        self.client.app.state.model = None
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["status"], "not_ready")
        self.assertFalse(response.json()["model_loaded"])

    def test_class_mapping(self):
        response = self.client.get("/api/quality/classes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["class_id"] for item in response.json()["classes"]], list(range(14)))

    def test_model_loading_and_class_mapping(self):
        fake_ultralytics = type("Ultralytics", (), {"YOLO": lambda *_args, **_kwargs: FakeModel()})
        with tempfile.NamedTemporaryFile() as model_file, patch.dict(sys.modules, {"ultralytics": fake_ultralytics}):
            with patch.object(main, "model_path", return_value=Path(model_file.name)):
                self.assertIsInstance(main.load_model(), FakeModel)

        invalid_model = FakeModel()
        invalid_model.names = {0: "wrong"}
        fake_ultralytics.YOLO = lambda *_args, **_kwargs: invalid_model
        with tempfile.NamedTemporaryFile() as model_file, patch.dict(sys.modules, {"ultralytics": fake_ultralytics}):
            with patch.object(main, "model_path", return_value=Path(model_file.name)):
                with self.assertRaisesRegex(RuntimeError, "class mapping"):
                    main.load_model()

    def test_missing_model_is_reported(self):
        with patch.object(main, "model_path", return_value=Path("missing-best.pt")):
            with self.assertRaisesRegex(RuntimeError, "was not found"):
                main.load_model()

    def test_default_model_path_is_independent_of_working_directory(self):
        working_directory = Path.cwd()
        with tempfile.TemporaryDirectory() as temporary_directory:
            try:
                os.chdir(temporary_directory)
                self.assertEqual(main.model_path(), main.project_root() / "models" / "vegqual" / "best.pt")
            finally:
                os.chdir(working_directory)

    def test_valid_image_prediction_and_bounding_box(self):
        self.client.app.state.model = FakeModel(FakeBoxes([[2, 3, 40, 50]], [12], [0.91]))
        response = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("sample.png", self.png_bytes(), "image/png")},
        )
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["image"], {"width": 80, "height": 60})
        self.assertEqual(result["detections"][0]["class_id"], 12)
        self.assertEqual(result["detections"][0]["class_name"], "fresh_potato")
        self.assertEqual(result["detections"][0]["bounding_box"], {"x1": 2, "y1": 3, "x2": 40, "y2": 50})
        self.assertEqual(result["visible_freshness_percentage"], 100)

    def test_prediction_enables_class_agnostic_nms(self):
        model = FakeModel()
        image = Image.new("RGB", (80, 60), color="green")

        with patch.object(
            model,
            "predict",
            wraps=model.predict,
        ) as predict_mock:
            main.run_prediction(
                model,
                image,
                0.25,
                640,
            )

        predict_mock.assert_called_once_with(
            source=image,
            conf=0.25,
            imgsz=640,
            device="cpu",
            agnostic_nms=True,
            iou=0.5,
            verbose=False,
        )


    def test_potato_class_ids_map_to_potato_not_capsicum(self):
        predictions = main.run_prediction(
            FakeModel(FakeBoxes([[2, 3, 40, 50], [10, 12, 30, 35]], [12, 0], [0.77, 0.63])),
            Image.new("RGB", (80, 60), color="green"),
            0.25,
            640,
        )
        self.assertEqual([item["class_name"] for item in predictions], ["fresh_potato", "defected_Potato"])
        self.assertEqual([item["vegetable"] for item in predictions], ["Potato", "Potato"])
        self.assertNotIn("Capsicum", [item["vegetable"] for item in predictions])

    def test_capsicum_class_id_is_preserved_in_raw_detection(self):
        predictions = main.run_prediction(
            FakeModel(FakeBoxes([[2, 3, 40, 50]], [9], [0.77])),
            Image.new("RGB", (80, 60), color="green"),
            0.25,
            640,
        )
        self.assertEqual(predictions[0]["class_id"], 9)
        self.assertEqual(predictions[0]["class_name"], "fresh_capsicum")
        self.assertEqual(predictions[0]["vegetable"], "Capsicum")
        self.assertEqual(predictions[0]["confidence"], 0.77)

    def test_mixed_vegetables_remain_separate_raw_detections(self):
        predictions = main.run_prediction(
            FakeModel(FakeBoxes([[2, 3, 40, 50], [10, 12, 30, 35]], [12, 9], [0.91, 0.82])),
            Image.new("RGB", (80, 60), color="green"),
            0.25,
            640,
        )
        self.assertEqual([item["vegetable"] for item in predictions], ["Potato", "Capsicum"])

    def test_unrecognized_model_class_is_not_silently_discarded(self):
        with self.assertRaisesRegex(RuntimeError, "unrecognized class ID"):
            main.run_prediction(
                FakeModel(FakeBoxes([[2, 3, 40, 50]], [14], [0.91])),
                Image.new("RGB", (80, 60), color="green"),
                0.25,
                640,
            )

    def test_exif_orientation_is_applied_before_inference(self):
        image = Image.new("RGB", (80, 60), color="green")
        exif = Image.Exif()
        exif[274] = 6
        stream = io.BytesIO()
        image.save(stream, format="JPEG", exif=exif)

        decoded, width, height = main.decode_image(stream.getvalue())

        self.assertEqual((width, height), (60, 80))
        self.assertEqual(decoded.mode, "RGB")

    def test_corrupt_and_unsupported_images_are_rejected(self):
        corrupt = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("bad.png", b"not an image", "image/png")},
        )
        unsupported = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("valid.gif", self.gif_bytes(), "image/gif")},
        )
        self.assertEqual(corrupt.status_code, 400)
        self.assertEqual(unsupported.status_code, 415)

    def test_confidence_out_of_range_is_rejected(self):
        response = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            data={"confidence": "1.1"},
            files={"file": ("sample.png", self.png_bytes(), "image/png")},
        )
        self.assertEqual(response.status_code, 422)

    def test_upload_size_limit(self):
        with patch.object(main, "MAX_UPLOAD_BYTES", 8):
            response = self.client.post(
                "/api/quality/predict",
                headers=self.headers(),
                files={"file": ("large.png", b"x" * 9, "image/png")},
            )
        self.assertEqual(response.status_code, 413)

    def test_multipart_body_limit(self):
        with patch.object(main, "MAX_UPLOAD_BYTES", 8):
            response = self.client.post(
                "/api/quality/predict",
                headers=self.headers(),
                files={"file": ("large.png", b"x" * (70 * 1024), "image/png")},
            )
        self.assertEqual(response.status_code, 413)

    def test_decoded_image_dimension_limit(self):
        with patch.object(main, "MAX_IMAGE_SIDE", 40):
            response = self.client.post(
                "/api/quality/predict",
                headers=self.headers(),
                files={"file": ("sample.png", self.png_bytes(), "image/png")},
            )
        self.assertEqual(response.status_code, 413)

    def test_empty_and_no_detection_freshness(self):
        empty = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("empty.png", b"", "image/png")},
        )
        self.assertEqual(empty.status_code, 400)
        result = main.summarize_predictions([])
        self.assertIsNone(result["visible_freshness_percentage"])
        self.assertEqual(result["total_detected_objects"], 0)
        self.assertEqual(result["fresh_count"], 0)

    def test_no_detection_prediction_returns_null_freshness(self):
        response = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("sample.png", self.png_bytes(), "image/png")},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["total_detected_objects"], 0)
        self.assertIsNone(response.json()["visible_freshness_percentage"])

    def test_model_unavailable_is_not_a_successful_prediction(self):
        self.client.app.state.model = None
        response = self.client.post(
            "/api/quality/predict",
            headers=self.headers(),
            files={"file": ("sample.png", self.png_bytes(), "image/png")},
        )
        self.assertEqual(response.status_code, 503)

    def test_freshness_is_object_count_based(self):
        predictions = [
            {"vegetable": "Potato", "condition": "fresh"},
            {"vegetable": "Potato", "condition": "defective"},
            {"vegetable": "Tomato", "condition": "fresh"},
        ]
        result = main.summarize_predictions(predictions)
        self.assertEqual(result["visible_freshness_percentage"], 66.67)
        self.assertEqual(result["per_vegetable_counts"]["Potato"], {"fresh": 1, "defective": 1, "total": 2})

    def test_prediction_requires_service_token(self):
        response = self.client.post(
            "/api/quality/predict",
            files={"file": ("sample.png", self.png_bytes(), "image/png")},
        )
        self.assertEqual(response.status_code, 401)


if __name__ == "__main__":
    unittest.main()
