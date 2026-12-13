"""
Optional isolated Python Forecasting Microservice for NewsBuddy 2.0.
Implements chronologically validated walk-forward splits (Naive, EMA, ARIMA, Gradient Boosting)
as specified in the NewsBuddy architecture roadmap.

Usage (optional):
  pip install fastapi uvicorn numpy pandas scikit-learn statsmodels
  uvicorn services.forecast_service:app --host 127.0.0.1 --port 8001

Then configure FORECAST_SERVICE_URL=http://127.0.0.1:8001 in server environment.
When unset, NewsBuddy automatically runs its built-in Node.js walk-forward engine.
"""

from datetime import datetime, timedelta, timezone
from typing import List
import math

try:
    from fastapi import FastAPI, HTTPException
    from pydantic import BaseModel, Field
    import numpy as np
    from sklearn.ensemble import GradientBoostingRegressor
    from statsmodels.tsa.arima.model import ARIMA
except ImportError as exc:  # pragma: no cover
    raise SystemExit(
        f"Optional Python forecasting dependencies missing ({exc}). "
        "Install fastapi, uvicorn, numpy, scikit-learn, statsmodels to run this standalone service."
    )

app = FastAPI(title="NewsBuddy Walk-Forward Forecasting Microservice", version="2.0.0")


class Candle(BaseModel):
    date: str
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


class ForecastRequest(BaseModel):
    symbol: str
    name: str
    horizonDays: int = Field(default=7, ge=3, le=14)
    candles: List[Candle]


def evaluate(model_name: str, actuals: np.ndarray, preds: np.ndarray, prevs: np.ndarray) -> dict:
    err = actuals - preds
    mae = float(np.mean(np.abs(err)))
    rmse = float(np.sqrt(np.mean(err ** 2)))
    mape = float(np.mean(np.abs(err) / np.maximum(actuals, 1e-6)) * 100.0)
    dir_acc = float(np.mean(np.sign(actuals - prevs) == np.sign(preds - prevs)) * 100.0)
    res_std = float(np.std(err, ddof=1)) if len(err) > 1 else 0.0
    return {
        "model": model_name,
        "mae": round(mae, 2),
        "rmse": round(rmse, 2),
        "mapePct": round(mape, 2),
        "directionalAccuracyPct": round(dir_acc, 1),
        "residualStd": round(res_std, 2),
        "sampleCount": int(len(actuals)),
    }


@app.post("/forecast")
def forecast(req: ForecastRequest) -> dict:
    closes = np.array([c.close for c in req.candles], dtype=float)
    n = len(closes)
    if n < 35:
        raise HTTPException(status_code=422, detail="At least 35 trading sessions required.")

    min_train = max(25, int(n * 0.65))
    actuals, prevs, naive_p, ema_p, arima_p, gbr_p = [], [], [], [], [], []

    for t in range(min_train, n):
        train = closes[:t]
        prev = float(train[-1])
        actuals.append(float(closes[t]))
        prevs.append(prev)
        naive_p.append(prev)

        alpha = 2.0 / 11.0
        ema_val = train[0]
        prev_ema = ema_val
        for val in train[1:]:
            prev_ema = ema_val
            ema_val = alpha * val + (1.0 - alpha) * ema_val
        ema_p.append(max(0.01, prev + 0.35 * (ema_val - prev_ema)))

        try:
            fit = ARIMA(train, order=(3, 1, 0)).fit()
            arima_p.append(max(0.01, float(fit.forecast(steps=1)[0])))
        except Exception:
            arima_p.append(prev)

        rets = np.diff(train) / np.maximum(train[:-1], 1e-6)
        if len(rets) > 8:
            X = np.array([rets[i - 5 : i] for i in range(5, len(rets))])
            y = rets[5:]
            gbr = GradientBoostingRegressor(n_estimators=25, max_depth=2, learning_rate=0.1, random_state=42)
            gbr.fit(X, y)
            next_ret = float(np.clip(gbr.predict([rets[-5:]])[0], -0.06, 0.06))
            gbr_p.append(max(0.01, prev * (1.0 + next_ret)))
        else:
            gbr_p.append(prev)

    actuals_arr = np.array(actuals)
    prevs_arr = np.array(prevs)
    benchmarks = sorted(
        [
            evaluate("Naive (Random Walk)", actuals_arr, np.array(naive_p), prevs_arr),
            evaluate("Adaptive EMA", actuals_arr, np.array(ema_p), prevs_arr),
            evaluate("ARIMA(3,1,0)", actuals_arr, np.array(arima_p), prevs_arr),
            evaluate("Gradient Boosted Trees", actuals_arr, np.array(gbr_p), prevs_arr),
        ],
        key=lambda b: b["rmse"],
    )

    winner = benchmarks[0]
    sigma = max(winner["residualStd"], float(closes[-1]) * 0.005)
    working = list(closes)
    last_dt = datetime.fromisoformat(req.candles[-1].date)
    points = []

    for h in range(1, req.horizonDays + 1):
        last_dt += timedelta(days=1)
        while last_dt.weekday() >= 5:
            last_dt += timedelta(days=1)
        pred = working[-1]
        if winner["model"] == "ARIMA(3,1,0)":
            try:
                pred = max(0.01, float(ARIMA(working, order=(3, 1, 0)).fit().forecast(steps=1)[0]))
            except Exception:
                pred = working[-1]
        working.append(pred)
        h_sigma = sigma * math.sqrt(h)
        points.append(
            {
                "step": h,
                "date": last_dt.strftime("%Y-%m-%d"),
                "predicted": round(pred, 2),
                "lower90": round(max(0.01, pred - 1.645 * h_sigma), 2),
                "upper90": round(pred + 1.645 * h_sigma, 2),
                "lower95": round(max(0.01, pred - 1.96 * h_sigma), 2),
                "upper95": round(pred + 1.96 * h_sigma, 2),
            }
        )

    return {
        "symbol": req.symbol,
        "name": req.name,
        "engine": "python-microservice",
        "validationMethod": "expanding-window-walk-forward",
        "trainingWindowMin": min_train,
        "validationSteps": len(actuals),
        "horizonDays": req.horizonDays,
        "selectedModel": winner["model"],
        "benchmarks": benchmarks,
        "lastClose": round(float(closes[-1]), 2),
        "lastDate": req.candles[-1].date,
        "forecast": points,
        "disclaimer": "Statistical walk-forward benchmark for analytical research only.",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
    }
