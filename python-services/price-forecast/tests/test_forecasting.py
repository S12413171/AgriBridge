from __future__ import annotations

import os
from pathlib import Path
import sys
import unittest

import numpy as np
import pandas as pd

SERVICE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE))
ML_ROOT = Path(os.getenv("PRICE_FORECAST_TEST_ML_ROOT", r"D:\AgriBridge-ML"))
os.environ.setdefault("PRICE_FORECAST_MODEL_DIR", str(SERVICE.parents[1] / "models" / "price-forecast"))

from data_provider import load_historical, normalize_district, normalize_market_key, series_frame
from feature_engineering import FEATURE_COLUMNS, build_feature_frame
from forecasting import (
    aggregate_live_observations,
    current_forecast,
    historical_replay,
    merge_compatible_sources,
    validate_identity,
)
from model_registry import MANIFEST_PATH, load_models, sha256
from readiness import current_readiness_report
from security import token_is_authorized


class ForecastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.historical = load_historical(ML_ROOT / "data" / "features_v2" / "market_daily_prices.parquet")
        cls.models = load_models()

    def test_manifest_integrity_and_all_horizons(self):
        self.assertEqual(set(self.models), {1, 3, 7})
        for horizon, model in self.models.items():
            path = SERVICE.parents[1] / "models" / "price-forecast" / ("xgboost_1d.joblib" if horizon == 1 else "xgboost_3d.joblib" if horizon == 3 else "xgboost_regularized_7d.joblib")
            self.assertEqual(sha256(path), model["artifact_sha256"])
            self.assertEqual(model["feature_columns"], FEATURE_COLUMNS)
            self.assertEqual(model["selection_role"], "experimental_ml_candidate")

    def test_feature_parity_against_saved_v2_parquet_and_no_target_leakage(self):
        expected = pd.read_parquet(ML_ROOT / "data" / "features_v2" / "forecast_features_all.parquet")
        row = expected.loc[(expected["commodity"] == "Onion") & (expected["district"] == "Ahilyanagar")].iloc[100]
        series = self.historical[
            self.historical["district"].eq(row["district"])
            & self.historical["market_key"].eq(row["market_key"])
            & self.historical["commodity"].eq(row["commodity"])
            & (self.historical["arrival_date"] <= row["forecast_origin"])
        ]
        actual = build_feature_frame(series).loc[lambda frame: frame["forecast_origin"].eq(row["forecast_origin"])].iloc[0]
        for column in FEATURE_COLUMNS:
            if pd.isna(row[column]):
                self.assertTrue(pd.isna(actual[column]), column)
            elif isinstance(row[column], (float, np.floating)):
                self.assertAlmostEqual(float(actual[column]), float(row[column]), places=10, msg=column)
            else:
                self.assertEqual(actual[column], row[column], column)
        self.assertEqual(list(actual[FEATURE_COLUMNS].index), FEATURE_COLUMNS)
        self.assertFalse(any(name.startswith("target_") for name in actual.index))

    def test_experimental_prediction_parity_all_horizons(self):
        features = pd.read_parquet(ML_ROOT / "data" / "features_v2" / "forecast_features_all.parquet")
        predictions = pd.read_parquet(ML_ROOT / "reports" / "v2" / "model_predictions.parquet")
        names = {1: "XGBoost", 3: "XGBoost", 7: "XGBoost Regularized"}
        for horizon, model in self.models.items():
            expected = predictions[
                predictions["split"].eq("test")
                & predictions["model"].eq(names[horizon])
                & predictions["horizon_days"].eq(horizon)
            ].head(3)
            inputs = expected.merge(features, on=["district", "market_key", "commodity", "forecast_origin"], validate="one_to_one")
            predicted = np.maximum(model["pipeline"].predict(inputs[model["feature_columns"]]), 0)
            np.testing.assert_allclose(predicted, inputs["predicted_price"], rtol=0, atol=1e-8)

    def test_daily_lags_preserve_missing_days_and_do_not_use_future_rows(self):
        data = pd.DataFrame([
            {"district": "Nashik", "market_key": "market a", "commodity": "Tomato", "arrival_date": "2025-01-01", "modal_price": 10.0},
            {"district": "Nashik", "market_key": "market a", "commodity": "Tomato", "arrival_date": "2025-01-03", "modal_price": 30.0},
            {"district": "Nashik", "market_key": "market a", "commodity": "Tomato", "arrival_date": "2025-01-04", "modal_price": 40.0},
        ])
        features = build_feature_frame(data)
        origin = features.set_index("forecast_origin").loc[pd.Timestamp("2025-01-03")]
        self.assertTrue(pd.isna(origin["lag_1"]))
        self.assertEqual(origin["rolling_mean_7"], 20.0)
        shorter = build_feature_frame(data.iloc[:2])
        self.assertNotIn(pd.Timestamp("2025-01-04"), set(shorter["forecast_origin"]))

    def test_persistence_calculation_and_single_report_is_not_claimed_as_trend(self):
        identity = ("Ahilyanagar", "ahmednagar", "Onion")
        request = {"district": "Ahilyanagar", "market_key": "ahmednagar", "commodity": "Onion", "horizon_days": 1, "method": "persistence", "observations": [self._live_row(*identity)]}
        result = current_forecast(request, self.historical, self.models, today=pd.Timestamp("2026-12-07").date())
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["predicted_price"], result["current_observed_price"])
        self.assertEqual(result["price_unit_status"], "unverified")
        self.assertIn("not a learned trend", result["data_coverage"]["persistence_interpretation"])
        self.assertFalse(result["data_coverage"]["historical_live_magnitude_combined"])

    def test_unit_and_observation_conflicts_are_rejected(self):
        identity = ("Ahilyanagar", "ahmednagar", "Onion")
        row = self._live_row(*identity)
        with self.assertRaisesRegex(ValueError, "conflicting_observations"):
            aggregate_live_observations([row, {**row, "modal_price": 120, "max_price": 120}], identity, today=pd.Timestamp("2026-12-07").date())
        with self.assertRaisesRegex(ValueError, "mixed_price_units"):
            aggregate_live_observations([row, {**row, "variety": "other", "price_unit": "kg"}], identity, today=pd.Timestamp("2026-12-07").date())
        with self.assertRaisesRegex(ValueError, "price_unit_incompatible"):
            merge_compatible_sources(pd.DataFrame(), pd.DataFrame(), units_compatible=False)

    def test_historical_live_conflict_uses_documented_live_precedence(self):
        hist = pd.DataFrame([{"arrival_date": "2026-01-01", "modal_price": 10.0}])
        live = pd.DataFrame([{"arrival_date": "2026-01-01", "modal_price": 12.0}])
        merged, conflicts = merge_compatible_sources(hist, live, units_compatible=True)
        self.assertEqual(merged.iloc[0]["modal_price"], 12.0)
        self.assertEqual(conflicts[0]["selected_source"], "live")

    def test_stale_and_insufficient_recent_history_have_structured_results(self):
        identity = ("Ahilyanagar", "ahmednagar", "Onion")
        row = self._live_row(*identity)
        stale = current_forecast({"district": identity[0], "market_key": identity[1], "commodity": identity[2], "horizon_days": 1, "method": "persistence", "observations": [row]}, self.historical, self.models, today=pd.Timestamp("2026-12-20").date())
        self.assertEqual(stale["status"], "stale_data")
        ml = current_forecast({"district": identity[0], "market_key": identity[1], "commodity": identity[2], "horizon_days": 1, "method": "experimental_ml", "observations": [row]}, self.historical, self.models, today=pd.Timestamp("2026-12-07").date())
        self.assertEqual(ml["status"], "insufficient_history")
        self.assertIsNone(ml["predicted_price"])

    def test_readiness_reports_observed_dates_windows_lags_and_existing_ml_blockers(self):
        identity = ("Ahilyanagar", "ahmednagar", "Onion")
        rows = [
            {**self._live_row(*identity), "reporting_date": "2026-12-01"},
            {**self._live_row(*identity), "reporting_date": "2026-12-06"},
            {**self._live_row(*identity), "reporting_date": "2026-12-07"},
            {**self._live_row(*identity), "reporting_date": "2026-12-07"},
        ]
        report = current_readiness_report(
            rows, self.historical, self.models, as_of_date=pd.Timestamp("2026-12-07").date()
        )
        series = next(
            row for row in report["market_series"]
            if (row["district"], row["market_key"], row["commodity"]) == identity
        )
        self.assertEqual(series["available_reporting_dates"], ["2026-12-01", "2026-12-06", "2026-12-07"])
        self.assertEqual(series["reporting_date_count"], 3)
        self.assertEqual(series["recent_coverage"]["7d"]["observed_days"], 3)
        self.assertEqual(series["recent_coverage"]["14d"]["observed_days"], 3)
        self.assertEqual(series["recent_coverage"]["30d"]["observed_days"], 3)
        self.assertTrue(series["exact_calendar_lag_availability"]["lag_1"])
        self.assertFalse(series["exact_calendar_lag_availability"]["lag_3"])
        self.assertEqual(series["rolling_window_availability"]["7d"]["observed_days"], 3)
        self.assertEqual(series["price_unit_status"], "unverified")
        self.assertFalse(series["experimental_ml_readiness"]["ready"])
        self.assertEqual(
            series["experimental_ml_readiness"]["reason"],
            "insufficient_recent_reporting_days",
        )
        self.assertIn("price_unit_compatibility_unverified", series["unavailable_reasons"])
        self.assertFalse(report["model_validation"]["current_experimental_ml_enabled"])
        self.assertEqual(
            report["model_validation"]["experimental_validation_status"],
            "candidate_not_selected_for_current_inference",
        )

    def test_readiness_marks_missing_and_incompatible_series_without_fabricating_dates(self):
        identity = ("Ahilyanagar", "ahmednagar", "Onion")
        report = current_readiness_report(
            [self._live_row("Unknown District", "unknown market", "Onion")],
            self.historical,
            self.models,
            as_of_date=pd.Timestamp("2026-12-07").date(),
        )
        known = next(
            row for row in report["market_series"]
            if (row["district"], row["market_key"], row["commodity"]) == identity
        )
        unmatched = next(
            row for row in report["market_series"]
            if row["district"] == "Unknown District"
        )
        self.assertEqual(known["available_reporting_dates"], [])
        self.assertEqual(known["experimental_ml_readiness"]["reason"], "no_current_observations")
        self.assertFalse(unmatched["market_identity_compatible"])
        self.assertIn("unsupported_market_series", unmatched["unavailable_reasons"])
        self.assertEqual(unmatched["available_reporting_dates"], ["2026-12-06"])

    def test_unsupported_series_and_commodity(self):
        with self.assertRaisesRegex(ValueError, "unsupported_commodity"):
            validate_identity("Ahilyanagar", "ahmednagar", "Capsicum", self.historical)
        with self.assertRaisesRegex(ValueError, "unsupported_market_series"):
            validate_identity("Ahilyanagar", "not-a-market", "Onion", self.historical)

    def test_source_alias_normalization_preserves_distinct_branches(self):
        self.assertEqual(normalize_district(" Sholapur "), "Solapur")
        self.assertEqual(normalize_market_key("APMC Nashik ( East ) APMC"), "nashik(east)")
        self.assertNotEqual(normalize_market_key("Nashik (East)"), normalize_market_key("Nashik (West)"))
        ambiguous = pd.DataFrame([
            {"district": "Ahilyanagar", "market_key": "Ahmednagar", "commodity": "Onion", "arrival_date": "2025-01-01", "modal_price": 10.0},
            {"district": "Ahilyanagar", "market_key": "APMC Ahmednagar", "commodity": "Onion", "arrival_date": "2025-01-02", "modal_price": 11.0},
        ])
        with self.assertRaisesRegex(ValueError, "ambiguous_market_identity"):
            validate_identity("Ahilyanagar", "ahmednagar", "Onion", ambiguous)

    def test_replay_is_labeled_historical_and_uses_only_rows_through_origin(self):
        series = self.historical[(self.historical["commodity"] == "Onion") & (self.historical["district"] == "Ahilyanagar")].iloc[100]
        request = {"district": series["district"], "market_key": series["market_key"], "commodity": "Onion", "horizon_days": 1, "method": "persistence", "forecast_origin": series["arrival_date"].date().isoformat()}
        result = historical_replay(request, self.historical, self.models)
        self.assertFalse(result["is_current_forecast"])
        self.assertEqual(result["data_coverage"]["source"], "historical_replay_only")
        self.assertEqual(result["predicted_price"], result["current_observed_price"])
        self.assertFalse(result["data_coverage"]["historical_live_magnitude_combined"])

    def test_experimental_replay_matches_saved_prediction_and_rejects_training_period(self):
        predictions = pd.read_parquet(ML_ROOT / "reports" / "v2" / "model_predictions.parquet")
        saved = predictions[
            predictions["split"].eq("test")
            & predictions["model"].eq("XGBoost")
            & predictions["horizon_days"].eq(1)
        ].iloc[0]
        request = {"district": saved["district"], "market_key": saved["market_key"], "commodity": saved["commodity"],
                   "horizon_days": 1, "method": "experimental_ml", "forecast_origin": saved["forecast_origin"].date().isoformat()}
        result = historical_replay(request, self.historical, self.models)
        self.assertAlmostEqual(result["predicted_price"], float(saved["predicted_price"]), places=8)
        self.assertEqual(result["selection_role"], "experimental_ml_candidate")
        request["forecast_origin"] = "2020-01-04"
        with self.assertRaisesRegex(ValueError, "replay_origin_pre_validation_period"):
            historical_replay(request, self.historical, self.models)

    def test_service_token_constant_time_helper_rejects_missing_and_wrong_tokens(self):
        self.assertTrue(token_is_authorized("secret", "secret"))
        self.assertFalse(token_is_authorized(None, "secret"))
        self.assertFalse(token_is_authorized("wrong", "secret"))

    @staticmethod
    def _live_row(district, market_key, commodity):
        return {"district": district, "market_key": market_key, "commodity": commodity,
                "reporting_date": "2026-12-06", "min_price": 100, "max_price": 120,
                "modal_price": 110, "price_unit": "unverified", "variety": "local", "grade": "A"}


if __name__ == "__main__":
    unittest.main()
