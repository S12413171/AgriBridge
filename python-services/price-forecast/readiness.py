"""Read-only current-market coverage diagnostics using forecast policy."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any

import pandas as pd

from data_provider import (
    normalize_commodity,
    normalize_district,
    normalize_market_key,
)
from forecasting import IST, aggregate_live_observations, current_forecast, policy, validate_identity


def current_readiness_report(
    observations: list[dict[str, Any]],
    historical: pd.DataFrame,
    models: dict[int, dict[str, Any]],
    as_of_date: date | None = None,
) -> dict[str, Any]:
    as_of_date = as_of_date or datetime.now(IST).date()
    coverage_policy = policy()
    grouped: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)

    for row in observations:
        identity = (
            normalize_district(str(row.get("district", ""))),
            normalize_market_key(str(row.get("market_key", ""))),
            normalize_commodity(str(row.get("commodity", ""))),
        )
        if not all(identity):
            raise ValueError("invalid_readiness_identity")
        grouped[identity].append(row)

    historical_identities: dict[tuple[str, str, str], tuple[str, str, str]] = {}
    historical_groups: dict[tuple[str, str, str], pd.DataFrame] = {}
    for (district, market_key, commodity), group in historical.groupby(
        ["district", "market_key", "commodity"], sort=False
    ):
        identity = (
            normalize_district(str(district)),
            normalize_market_key(str(market_key)),
            normalize_commodity(str(commodity)),
        )
        historical_identities.setdefault(identity, (str(district), str(market_key), str(commodity)))
        if identity in historical_groups:
            historical_groups[identity] = pd.concat([historical_groups[identity], group])
        else:
            historical_groups[identity] = group

    identities = sorted(set(historical_identities) | set(grouped))
    series_reports = []
    for identity in identities:
        rows = grouped.get(identity, [])
        district, market_key, commodity = (
            (rows[0]["district"], rows[0]["market_key"], rows[0]["commodity"])
            if rows
            else historical_identities[identity]
        )
        display_identity = {
            "district": normalize_district(str(district)),
            "market_key": normalize_market_key(str(market_key)),
            "commodity": normalize_commodity(str(commodity)),
        }
        reasons: list[str] = []
        identity_compatible = False
        series_history = historical_groups.get(identity)
        if series_history is None:
            reasons.append("unsupported_market_series")
        else:
            try:
                validate_identity(
                    display_identity["district"],
                    display_identity["market_key"],
                    display_identity["commodity"],
                    series_history,
                )
                identity_compatible = True
            except ValueError as exc:
                reasons.append(str(exc))

        daily = pd.DataFrame(columns=["arrival_date", "modal_price"])
        live_coverage: dict[str, Any] = {}
        readiness_status = "unavailable"
        readiness_reason = "no_current_observations"
        if not rows:
            reasons.append(readiness_reason)
        else:
            try:
                daily, live_coverage = aggregate_live_observations(rows, identity, today=as_of_date)
                if identity_compatible:
                    request = {
                        **display_identity,
                        "horizon_days": 1,
                        "method": "experimental_ml",
                        "observations": rows,
                    }
                    forecast = current_forecast(request, series_history, models, today=as_of_date)
                    readiness_status = forecast["status"]
                    readiness_reason = forecast.get("unavailable_reason") or "current_experimental_ml_available"
                    if readiness_status != "available":
                        reasons.append(readiness_reason)
                else:
                    readiness_reason = reasons[-1]
            except ValueError as exc:
                readiness_reason = str(exc)
                reasons.append(readiness_reason)
                readiness_status = "unavailable"
                daily = pd.DataFrame(columns=["arrival_date", "modal_price"])

        reporting_dates = sorted(
            value.date().isoformat() for value in daily.get("arrival_date", pd.Series(dtype="datetime64[ns]"))
        )
        date_set = {date.fromisoformat(value) for value in reporting_dates}
        latest = date.fromisoformat(reporting_dates[-1]) if reporting_dates else None
        recent_coverage = {}
        for days in (7, 14, 30):
            first_day = as_of_date - timedelta(days=days - 1)
            matching_dates = sorted(
                value.isoformat() for value in date_set if first_day <= value <= as_of_date
            )
            recent_coverage[f"{days}d"] = {
                "reporting_dates": matching_dates,
                "observed_days": len(matching_dates),
                "calendar_days": days,
                "coverage_ratio": round(len(matching_dates) / days, 4),
            }

        exact_lags = {
            f"lag_{days}": bool(latest and latest - timedelta(days=days) in date_set)
            for days in (1, 3, 7, 14, 30)
        }
        rolling_windows = {}
        for days in (7, 14, 30):
            window_dates = (
                [value for value in date_set if latest - timedelta(days=days - 1) <= value <= latest]
                if latest
                else []
            )
            rolling_windows[f"{days}d"] = {
                "observed_days": len(window_dates),
                "available": bool(window_dates),
            }

        if any(not available for available in exact_lags.values()) and rows:
            reasons.append("one_or_more_exact_calendar_lags_missing")
        if rows:
            reasons.append("price_unit_compatibility_unverified")
        if readiness_status == "available":
            readiness = {"ready": True, "status": readiness_status, "reason": None}
        else:
            readiness = {
                "ready": False,
                "status": readiness_status,
                "reason": readiness_reason,
            }

        series_reports.append({
            **display_identity,
            "market_identity_compatible": identity_compatible,
            "available_reporting_dates": reporting_dates,
            "reporting_date_count": len(reporting_dates),
            "latest_reporting_date": reporting_dates[-1] if reporting_dates else None,
            "latest_age_days": live_coverage.get("latest_age_days"),
            "recent_coverage": recent_coverage,
            "exact_calendar_lag_availability": exact_lags,
            "rolling_window_availability": rolling_windows,
            "price_unit_status": "unverified",
            "reported_price_units": sorted({str(row.get("price_unit") or "unverified") for row in rows}),
            "experimental_ml_readiness": readiness,
            "unavailable_reasons": list(dict.fromkeys(reasons)),
        })

    candidates = [
        {"horizon_days": horizon, "selection_role": model.get("selection_role")}
        for horizon, model in sorted(models.items())
        if model.get("selection_role") == "experimental_ml_candidate"
    ]
    return {
        "as_of_date": as_of_date.isoformat(),
        "read_only": True,
        "source_observation_count": len(observations),
        "market_series_count": len(series_reports),
        "coverage_policy": coverage_policy,
        "model_validation": {
            "selected_current_method": "persistence",
            "experimental_models": candidates,
            "experimental_validation_status": "candidate_not_selected_for_current_inference",
            "current_experimental_ml_enabled": False,
        },
        "market_series": series_reports,
    }
