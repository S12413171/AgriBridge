import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
import main


class RouteOptimizationServiceTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(
            os.environ,
            {
                "ROUTE_OPTIMIZATION_SERVICE_TOKEN": "test-token-with-at-least-32-characters",
                "AGRIBRIDGE_ENVIRONMENT": "development",
                "AGRIBRIDGE_ENABLE_DEMO_SERVICES": "true",
            },
        )
        self.environment.start()
        self.client = TestClient(main.app)
        self.headers = {"X-Service-Token": os.environ["ROUTE_OPTIMIZATION_SERVICE_TOKEN"]}
        self.payload = {
            "pickup_locations": [{
                "farmer_id": "farmer-1",
                "farmer_name": "Farmer One",
                "location": {"lat": 19.0, "lng": 73.0},
                "quantity": 10,
            }],
            "delivery_location": {
                "buyer_id": "buyer-1",
                "buyer_name": "Buyer One",
                "location": {"lat": 19.1, "lng": 73.1},
            },
            "vehicle_capacity": 100,
        }

    def tearDown(self):
        self.environment.stop()

    def test_optimization_requires_internal_service_token(self):
        response = self.client.post("/optimize", json=self.payload)
        self.assertEqual(response.status_code, 401)

    def test_demo_route_calculation_requires_explicit_nonproduction_enablement(self):
        with patch.dict(os.environ, {"AGRIBRIDGE_ENABLE_DEMO_SERVICES": "false"}):
            response = self.client.post("/optimize", json=self.payload, headers=self.headers)
        self.assertEqual(response.status_code, 503)

    def test_pickup_list_is_bounded(self):
        self.payload["pickup_locations"] = self.payload["pickup_locations"] * 101
        response = self.client.post("/optimize", json=self.payload, headers=self.headers)
        self.assertEqual(response.status_code, 422)

    def test_total_quantity_must_fit_vehicle_capacity(self):
        self.payload["vehicle_capacity"] = 5
        response = self.client.post("/optimize", json=self.payload, headers=self.headers)
        self.assertEqual(response.status_code, 400)

    def test_duplicate_pickup_values_do_not_break_direct_route_calculation(self):
        pickup = main.PickupLocation.model_validate(self.payload["pickup_locations"][0])
        delivery = main.DeliveryLocation.model_validate(self.payload["delivery_location"])
        route = main.calculate_direct_route([pickup, pickup.model_copy()], delivery)
        self.assertGreaterEqual(route.total_distance, 0)
        self.assertEqual(len(route.stops), 4)


if __name__ == "__main__":
    unittest.main()
