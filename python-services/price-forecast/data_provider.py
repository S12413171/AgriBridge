"""Read-only historical provider and conservative source normalization."""
from __future__ import annotations

import os
import re
import math
from pathlib import Path

import pandas as pd

from feature_engineering import KEYS

DEFAULT_HISTORICAL_PATH = Path(__file__).resolve().parents[2] / "data" / "market_daily_prices.parquet"
DISTRICT_ALIASES = {
    "sholapur": "Solapur", "solapur": "Solapur", "nasik": "Nashik", "nashik": "Nashik",
    "ahmednagar": "Ahilyanagar", "ahilyanagar": "Ahilyanagar", "amarawati": "Amravati",
    "amrawati": "Amravati", "jalana": "Jalna", "vashim": "Washim",
    "chattrapati sambhajinagar": "Chhatrapati Sambhajinagar",
    "dharashiv (usmanabad)": "Dharashiv",
}
COMMODITY_ALIASES = {
    "tomato": "Tomato", "onion": "Onion", "potato": "Potato",
    "brinjal": "Brinjal", "bitter gourd": "Bitter Gourd",
    "pointed gourd (parval)": "Pointed Gourd", "pointed gourd": "Pointed Gourd",
    "carrot": "Carrot", "cabbage": "Cabbage", "cauliflower": "Cauliflower",
}
SUPPORTED_COMMODITIES = ("Tomato", "Onion", "Potato")


def clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value)).strip()


def normalize_district(value: str) -> str:
    text = clean_text(value)
    return DISTRICT_ALIASES.get(text.casefold(), text)


def normalize_market_key(value: str) -> str:
    text = clean_text(value).casefold()
    text = re.sub(r"^apmc\s+", "", text)
    text = re.sub(r"\s+apmc$", "", text)
    text = re.sub(r"\s*\(\s*", "(", text)
    text = re.sub(r"\s*\)\s*", ")", text)
    return text.strip()


def normalize_commodity(value: str) -> str:
    text = clean_text(value)
    return COMMODITY_ALIASES.get(text.casefold(), text)


def historical_path() -> Path:
    configured = Path(os.getenv("PRICE_FORECAST_HISTORICAL_PATH", str(DEFAULT_HISTORICAL_PATH)))
    return configured.resolve()


def load_historical(path: Path | None = None) -> pd.DataFrame:
    source = path or historical_path()
    if os.getenv("PRICE_FORECAST_HISTORICAL_OPTIONAL", "false").strip().lower() in {"1", "true", "yes"}:
        if not source.is_file():
            return pd.DataFrame(columns=KEYS + ["arrival_date", "modal_price"])
    df = pd.read_parquet(source)
    required = set(KEYS + ["arrival_date", "modal_price"])
    if not required.issubset(df.columns):
        raise RuntimeError("Historical artifact schema does not match V2 market_daily_prices")
    df = df[KEYS + ["arrival_date", "modal_price"]].copy()
    df["arrival_date"] = pd.to_datetime(df["arrival_date"], errors="raise").dt.normalize()
    df["modal_price"] = pd.to_numeric(df["modal_price"], errors="raise")
    if df.duplicated(KEYS + ["arrival_date"]).any():
        raise RuntimeError("Historical artifact contains duplicate market-day rows")
    if not df["modal_price"].map(lambda value: math.isfinite(float(value)) and float(value) > 0).all():
        raise RuntimeError("Historical artifact contains invalid market-day prices")
    return df.sort_values(KEYS + ["arrival_date"]).reset_index(drop=True)


def series_frame(df: pd.DataFrame, district: str, market_key: str, commodity: str, through: str | None = None) -> pd.DataFrame:
    """Select only the exact normalized series; branches remain distinct."""
    key = (normalize_district(district), normalize_market_key(market_key), normalize_commodity(commodity))
    selected = df[
        df["district"].eq(key[0])
        & df["market_key"].map(normalize_market_key).eq(key[1])
        & df["commodity"].map(normalize_commodity).eq(key[2])
    ].copy()
    if through:
        selected = selected[selected["arrival_date"] <= pd.Timestamp(through)]
    return selected
