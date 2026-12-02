import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
import main


class DemandForecastServiceTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(
            os.environ,
            {
                "DEMAND_FORECASTING_SERVICE_TOKEN": "test-token-with-at-least-32-characters",
                "AGRIBRIDGE_ENVIRONMENT": "development",
                "AGRIBRIDGE_ENABLE_DEMO_FORECASTS": "true",
            },
        )
        self.environment.start()
        self.client = TestClient(main.app)
        self.headers = {"X-Service-Token": os.environ["DEMAND_FORECASTING_SERVICE_TOKEN"]}

    def tearDown(self):
        self.environment.stop()

    def test_forecast_requires_internal_service_token(self):
        response = self.client.post(
            "/forecast",
            json={"product_name": "Tomatoes", "forecast_days": 7},
        )
        self.assertEqual(response.status_code, 401)

    def test_demo_forecast_is_explicit_and_deterministic_without_confidence_claim(self):
        payload = {"product_name": "Tomatoes", "forecast_days": 7}
        first = self.client.post("/forecast", json=payload, headers=self.headers)
        second = self.client.post("/forecast", json=payload, headers=self.headers)

        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json(), second.json())
        self.assertIsNone(first.json()["confidence_level"])
        self.assertTrue(first.json()["model_info"]["demo_mode"])

    def test_production_mode_disables_illustrative_forecasts(self):
        with patch.dict(os.environ, {"AGRIBRIDGE_ENVIRONMENT": "production"}):
            response = self.client.post(
                "/forecast",
                json={"product_name": "Tomatoes", "forecast_days": 7},
                headers=self.headers,
            )
        self.assertEqual(response.status_code, 503)

    def test_forecast_horizon_is_bounded(self):
        response = self.client.post(
            "/forecast",
            json={"product_name": "Tomatoes", "forecast_days": 366},
            headers=self.headers,
        )
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
