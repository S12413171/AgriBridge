"""Authentication helpers shared by the HTTP layer and unit tests."""
from __future__ import annotations

import hmac
import os


def token_is_authorized(candidate: str | None, configured: str | None = None) -> bool:
    expected = configured if configured is not None else os.getenv("PRICE_FORECAST_SERVICE_TOKEN", "")
    return bool(expected and candidate and hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8")))
