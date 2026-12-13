from __future__ import annotations

import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

SERVICE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE))

from artifact_bundle import install_archive, install_model_archive, package, package_models


class ArtifactBundleTests(unittest.TestCase):
    def test_package_and_install_verify_manifest_hashes(self):
        model_bytes = b"trusted-model"
        dataset_bytes = b"private-historical-data"
        records = {
            "xgboost_1d.joblib": {
                "size_bytes": len(model_bytes),
                "sha256": hashlib.sha256(model_bytes).hexdigest(),
            },
            "market_daily_prices.parquet": {
                "size_bytes": len(dataset_bytes),
                "sha256": hashlib.sha256(dataset_bytes).hexdigest(),
            },
        }

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_models = root / "source-models"
            source_models.mkdir()
            (source_models / "xgboost_1d.joblib").write_bytes(model_bytes)
            source_dataset = root / "source.parquet"
            source_dataset.write_bytes(dataset_bytes)
            archive = root / "bundle.zip"

            package(records, source_models, source_dataset, archive)
            installed_models = root / "installed-models"
            installed_dataset = root / "data" / "market_daily_prices.parquet"
            install_archive(archive, records, installed_models, installed_dataset)

            self.assertEqual((installed_models / "xgboost_1d.joblib").read_bytes(), model_bytes)
            self.assertEqual(installed_dataset.read_bytes(), dataset_bytes)

            invalid_archive = root / "invalid.zip"
            with zipfile.ZipFile(invalid_archive, "w", compression=zipfile.ZIP_STORED) as bundle:
                bundle.writestr("xgboost_1d.joblib", b"altered-model")
                bundle.writestr("market_daily_prices.parquet", dataset_bytes)
            with self.assertRaisesRegex(ValueError, "does not match model_manifest.json"):
                install_archive(invalid_archive, records, installed_models, installed_dataset)

    def test_model_only_package_excludes_historical_dataset(self):
        model_bytes = b"trusted-model-only"
        records = {
            "xgboost_1d.joblib": {
                "size_bytes": len(model_bytes),
                "sha256": hashlib.sha256(model_bytes).hexdigest(),
            },
        }

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_models = root / "source-models"
            source_models.mkdir()
            (source_models / "xgboost_1d.joblib").write_bytes(model_bytes)
            archive = root / "model-only.zip"
            package_models(records, source_models, archive)

            with zipfile.ZipFile(archive) as bundle:
                self.assertEqual(set(bundle.namelist()), {"xgboost_1d.joblib"})

            installed_models = root / "installed-models"
            install_model_archive(archive, records, installed_models)
            self.assertEqual((installed_models / "xgboost_1d.joblib").read_bytes(), model_bytes)


if __name__ == "__main__":
    unittest.main()
