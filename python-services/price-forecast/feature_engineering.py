"""Inference feature generation matching scripts/09_feature_engineering_v2.py."""
from __future__ import annotations

import numpy as np
import pandas as pd

KEYS = ["district", "market_key", "commodity"]
CATEGORICAL = KEYS.copy()
NUMERICAL = [
    "current_price", "lag_1", "lag_3", "lag_7", "lag_14", "lag_30",
    "rolling_mean_7", "rolling_mean_14", "rolling_mean_30",
    "rolling_std_7", "rolling_std_14", "rolling_std_30",
    "reporting_count_7", "reporting_count_14", "reporting_count_30",
    "change_7", "change_14", "year", "month", "day_of_week",
    "day_of_year", "month_sin", "month_cos",
]
FEATURE_COLUMNS = CATEGORICAL + NUMERICAL
HORIZONS = (1, 3, 7)


def build_feature_frame(observations: pd.DataFrame) -> pd.DataFrame:
    """Build all V2 feature rows from one already aggregated market-day series.

    Input columns are exactly the three identity keys, arrival_date and
    modal_price. There must be at most one positive finite price per day.
    Missing calendar dates stay missing; no value is forward-filled.
    """
    required = set(KEYS + ["arrival_date", "modal_price"])
    if not required.issubset(observations.columns) or observations.empty:
        raise ValueError("A non-empty daily market series is required")
    df = observations[KEYS + ["arrival_date", "modal_price"]].copy()
    df["arrival_date"] = pd.to_datetime(df["arrival_date"], errors="raise").dt.normalize()
    df["modal_price"] = pd.to_numeric(df["modal_price"], errors="raise")
    if df[KEYS].nunique(dropna=False).max() != 1:
        raise ValueError("Feature input must contain exactly one market series")
    if df.duplicated(KEYS + ["arrival_date"]).any():
        raise ValueError("Feature input has conflicting market-day observations")
    values = df["modal_price"].to_numpy(dtype=float)
    if not np.isfinite(values).all() or (values <= 0).any():
        raise ValueError("Market-day prices must be finite and positive")

    df = df.sort_values(KEYS + ["arrival_date"])
    key = tuple(df.iloc[0][k] for k in KEYS)
    prices = df.set_index("arrival_date")["modal_price"]
    calendar = pd.date_range(prices.index.min(), prices.index.max(), freq="D")
    prices = prices.reindex(calendar)
    features = pd.DataFrame(index=calendar)
    features["current_price"] = prices
    for name, value in zip(KEYS, key):
        features[name] = value
    for lag in (1, 3, 7, 14, 30):
        features[f"lag_{lag}"] = prices.shift(lag)
    for window in (7, 14, 30):
        rolling = prices.rolling(window, min_periods=1)
        features[f"rolling_mean_{window}"] = rolling.mean()
        features[f"rolling_std_{window}"] = rolling.std()
        features[f"reporting_count_{window}"] = prices.notna().astype(int).rolling(window, min_periods=1).sum()
    features["change_7"] = prices / prices.shift(7) - 1
    features["change_14"] = prices / prices.shift(14) - 1
    features["year"] = calendar.year
    features["month"] = calendar.month
    features["day_of_week"] = calendar.day_of_week
    features["day_of_year"] = calendar.day_of_year
    features["month_sin"] = np.sin(2 * np.pi * calendar.month / 12)
    features["month_cos"] = np.cos(2 * np.pi * calendar.month / 12)
    features.index.name = "forecast_origin"
    features = features[features["current_price"].notna()].replace([np.inf, -np.inf], np.nan)
    return features.reset_index()
