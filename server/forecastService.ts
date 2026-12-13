import { computeEMA, computeRSI, getMarketHistory, type OhlcvCandle } from './marketService.ts';
import { isSafeHttpUrl } from './middleware/security.ts';
import { recordUsageStat } from './middleware/telemetry.ts';

export interface ModelBenchmark {
  model: 'Naive (Random Walk)' | 'Adaptive EMA' | 'ARIMA(3,1,0)' | 'Gradient Boosted Trees';
  mae: number;
  rmse: number;
  mapePct: number;
  directionalAccuracyPct: number;
  residualStd: number;
  sampleCount: number;
}

export interface ForecastPoint {
  step: number;
  date: string;
  predicted: number;
  lower90: number;
  upper90: number;
  lower95: number;
  upper95: number;
}

export interface ForecastResult {
  symbol: string;
  name: string;
  engine: 'nodejs-walk-forward' | 'python-microservice';
  validationMethod: 'expanding-window-walk-forward';
  trainingWindowMin: number;
  validationSteps: number;
  horizonDays: number;
  selectedModel: ModelBenchmark['model'];
  benchmarks: ModelBenchmark[];
  lastClose: number;
  lastDate: string;
  forecast: ForecastPoint[];
  disclaimer: string;
  generatedAt: string;
}

function round(val: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) {
        pivotRow = r;
      }
    }
    if (Math.abs(M[pivotRow][col]) < 1e-10) continue;
    [M[col], M[pivotRow]] = [M[pivotRow], M[col]];

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

// ARIMA(p, 1, 0): Ridge-regularized autoregressive fit strictly on training prefix [0..endIdx]
function fitArimaP10(closes: number[], p = 3, ridgeLambda = 1e-3): number[] {
  const diffs: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    diffs.push(closes[i] - closes[i - 1]);
  }
  if (diffs.length <= p + 2) return new Array(p + 1).fill(0);

  const dim = p + 1; // intercept + p lags
  const XtX: number[][] = Array.from({ length: dim }, () => new Array(dim).fill(0));
  const Xty: number[] = new Array(dim).fill(0);

  for (let t = p; t < diffs.length; t++) {
    const x = [1];
    for (let lag = 1; lag <= p; lag++) {
      x.push(diffs[t - lag]);
    }
    const y = diffs[t];
    for (let i = 0; i < dim; i++) {
      Xty[i] += x[i] * y;
      for (let j = 0; j < dim; j++) {
        XtX[i][j] += x[i] * x[j];
      }
    }
  }

  for (let i = 0; i < dim; i++) {
    XtX[i][i] += ridgeLambda;
  }

  return solveLinearSystem(XtX, Xty);
}

function predictArimaNext(closes: number[], coeffs: number[], p = 3): number {
  const n = closes.length;
  if (n <= p) return closes[n - 1];
  let predDiff = coeffs[0] ?? 0;
  for (let lag = 1; lag <= p; lag++) {
    const d = closes[n - lag] - closes[n - lag - 1];
    predDiff += (coeffs[lag] ?? 0) * d;
  }
  // Clamp extreme single-step drift to +/- 8% of current price for numerical stability
  const maxStep = closes[n - 1] * 0.08;
  const boundedDiff = Math.max(-maxStep, Math.min(maxStep, predDiff));
  return Math.max(0.01, closes[n - 1] + boundedDiff);
}

interface DecisionStump {
  featureIdx: number;
  threshold: number;
  leftVal: number;
  rightVal: number;
}

function buildFeatureVector(closes: number[], idx: number, rsi: Array<number | null>, ema5: Array<number | null>, ema15: Array<number | null>): number[] {
  const curr = closes[idx];
  const r1 = idx >= 1 && closes[idx - 1] > 0 ? (curr - closes[idx - 1]) / closes[idx - 1] : 0;
  const r2 = idx >= 2 && closes[idx - 2] > 0 ? (closes[idx - 1] - closes[idx - 2]) / closes[idx - 2] : 0;
  const mom5 = idx >= 5 && closes[idx - 5] > 0 ? (curr - closes[idx - 5]) / closes[idx - 5] : 0;
  const rsiNorm = ((rsi[idx] ?? 50) - 50) / 50;
  const emaSpread =
    ema5[idx] !== null && ema15[idx] !== null && curr > 0 ? (ema5[idx]! - ema15[idx]!) / curr : 0;

  let vol10 = 0;
  if (idx >= 10) {
    const windowRets: number[] = [];
    for (let k = idx - 9; k <= idx; k++) {
      if (closes[k - 1] > 0) windowRets.push((closes[k] - closes[k - 1]) / closes[k - 1]);
    }
    const avg = windowRets.reduce((a, v) => a + v, 0) / Math.max(1, windowRets.length);
    const v = windowRets.reduce((a, val) => a + (val - avg) ** 2, 0) / Math.max(1, windowRets.length);
    vol10 = Math.sqrt(v);
  }

  return [r1, r2, mom5, rsiNorm, emaSpread, vol10];
}

function fitGbdtStumps(
  features: number[][],
  targets: number[],
  nEstimators = 18,
  learningRate = 0.12
): { baseValue: number; stumps: DecisionStump[]; learningRate: number } {
  const n = targets.length;
  if (n === 0) return { baseValue: 0, stumps: [], learningRate };
  const baseValue = targets.reduce((a, v) => a + v, 0) / n;
  const preds = new Array(n).fill(baseValue);
  const stumps: DecisionStump[] = [];
  const numFeatures = features[0]?.length ?? 0;

  for (let m = 0; m < nEstimators; m++) {
    const residuals = targets.map((y, i) => y - preds[i]);
    let bestStump: DecisionStump | null = null;
    let bestLoss = Number.POSITIVE_INFINITY;

    for (let f = 0; f < numFeatures; f++) {
      const colValues = features.map((row) => row[f]).sort((a, b) => a - b);
      // Evaluate quantile split thresholds for fast, deterministic boosting
      const candidateIdx = [0.2, 0.35, 0.5, 0.65, 0.8].map((q) =>
        Math.min(colValues.length - 1, Math.floor(q * colValues.length))
      );

      for (const ci of candidateIdx) {
        const threshold = colValues[ci];
        let leftSum = 0;
        let leftCount = 0;
        let rightSum = 0;
        let rightCount = 0;

        for (let i = 0; i < n; i++) {
          if (features[i][f] <= threshold) {
            leftSum += residuals[i];
            leftCount += 1;
          } else {
            rightSum += residuals[i];
            rightCount += 1;
          }
        }
        if (leftCount === 0 || rightCount === 0) continue;

        const leftVal = leftSum / leftCount;
        const rightVal = rightSum / rightCount;
        let loss = 0;
        for (let i = 0; i < n; i++) {
          const err = residuals[i] - (features[i][f] <= threshold ? leftVal : rightVal);
          loss += err * err;
        }

        if (loss < bestLoss) {
          bestLoss = loss;
          bestStump = { featureIdx: f, threshold, leftVal, rightVal };
        }
      }
    }

    if (!bestStump) break;
    stumps.push(bestStump);
    for (let i = 0; i < n; i++) {
      const update =
        features[i][bestStump.featureIdx] <= bestStump.threshold
          ? bestStump.leftVal
          : bestStump.rightVal;
      preds[i] += learningRate * update;
    }
  }

  return { baseValue, stumps, learningRate };
}

function predictGbdtReturn(
  model: { baseValue: number; stumps: DecisionStump[]; learningRate: number },
  feat: number[]
): number {
  let out = model.baseValue;
  for (const s of model.stumps) {
    out += model.learningRate * (feat[s.featureIdx] <= s.threshold ? s.leftVal : s.rightVal);
  }
  return Math.max(-0.06, Math.min(0.06, out));
}

function evaluateErrors(
  model: ModelBenchmark['model'],
  actuals: number[],
  predictions: number[],
  previousCloses: number[]
): ModelBenchmark {
  const n = actuals.length;
  if (n === 0) {
    return { model, mae: 0, rmse: 0, mapePct: 0, directionalAccuracyPct: 0, residualStd: 0, sampleCount: 0 };
  }

  let absErrSum = 0;
  let sqErrSum = 0;
  let pctErrSum = 0;
  let dirHits = 0;
  const residuals: number[] = [];

  for (let i = 0; i < n; i++) {
    const err = actuals[i] - predictions[i];
    residuals.push(err);
    absErrSum += Math.abs(err);
    sqErrSum += err * err;
    pctErrSum += actuals[i] > 0 ? Math.abs(err) / actuals[i] : 0;

    const actualDir = Math.sign(actuals[i] - previousCloses[i]);
    const predDir = Math.sign(predictions[i] - previousCloses[i]);
    if (actualDir === predDir || (actualDir === 0 && predDir === 0)) {
      dirHits += 1;
    }
  }

  const meanRes = residuals.reduce((a, v) => a + v, 0) / n;
  const resVar = residuals.reduce((a, v) => a + (v - meanRes) ** 2, 0) / Math.max(1, n - 1);

  return {
    model,
    mae: round(absErrSum / n, 2),
    rmse: round(Math.sqrt(sqErrSum / n), 2),
    mapePct: round((pctErrSum / n) * 100, 2),
    directionalAccuracyPct: round((dirHits / n) * 100, 1),
    residualStd: round(Math.sqrt(Math.max(0, resVar)), 2),
    sampleCount: n,
  };
}

function nextBusinessDays(startIsoDate: string, count: number): string[] {
  const dates: string[] = [];
  const d = new Date(`${startIsoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    d.setTime(now.getTime());
  }
  while (dates.length < count) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
  }
  return dates;
}

export function runWalkForwardForecast(
  candles: OhlcvCandle[],
  symbol: string,
  name: string,
  horizonDays = 7
): ForecastResult {
  const closes = candles.map((c) => c.close);
  const n = closes.length;
  const clampedHorizon = Math.min(14, Math.max(3, Math.floor(horizonDays)));

  if (n < 35) {
    throw new Error(`At least 35 trading sessions are required for walk-forward chronological validation (received ${n}).`);
  }

  const minTrain = Math.max(25, Math.floor(n * 0.65));
  const validationIndices: number[] = [];
  for (let t = minTrain; t < n; t++) {
    validationIndices.push(t);
  }

  const actuals: number[] = [];
  const prevCloses: number[] = [];
  const naivePreds: number[] = [];
  const emaPreds: number[] = [];
  const arimaPreds: number[] = [];
  const gbdtPreds: number[] = [];

  for (const t of validationIndices) {
    // Strictly slice prefix [0..t-1] so NO future observations leak into feature engineering or model fitting
    const trainCloses = closes.slice(0, t);
    const prev = trainCloses[trainCloses.length - 1];
    actuals.push(closes[t]);
    prevCloses.push(prev);

    // 1. Naive (Random Walk)
    naivePreds.push(prev);

    // 2. Adaptive EMA (10-period damped trend)
    const emaSeries = computeEMA(trainCloses, 10);
    const lastEma = emaSeries[emaSeries.length - 1] ?? prev;
    const prevEma = emaSeries[emaSeries.length - 2] ?? lastEma;
    emaPreds.push(Math.max(0.01, prev + 0.35 * (lastEma - prevEma)));

    // 3. ARIMA(3,1,0)
    const arimaCoeffs = fitArimaP10(trainCloses, 3);
    arimaPreds.push(predictArimaNext(trainCloses, arimaCoeffs, 3));

    // 4. Gradient Boosted Decision Stumps (GBDT)
    const rsi = computeRSI(trainCloses, 14);
    const ema5 = computeEMA(trainCloses, 5);
    const ema15 = computeEMA(trainCloses, 15);
    const X: number[][] = [];
    const y: number[] = [];
    for (let k = 15; k < trainCloses.length - 1; k++) {
      X.push(buildFeatureVector(trainCloses, k, rsi, ema5, ema15));
      y.push(trainCloses[k] > 0 ? (trainCloses[k + 1] - trainCloses[k]) / trainCloses[k] : 0);
    }
    const gbdt = fitGbdtStumps(X, y, 16, 0.12);
    const latestFeat = buildFeatureVector(trainCloses, trainCloses.length - 1, rsi, ema5, ema15);
    const predRet = predictGbdtReturn(gbdt, latestFeat);
    gbdtPreds.push(Math.max(0.01, prev * (1 + predRet)));
  }

  const benchmarks: ModelBenchmark[] = [
    evaluateErrors('Naive (Random Walk)', actuals, naivePreds, prevCloses),
    evaluateErrors('Adaptive EMA', actuals, emaPreds, prevCloses),
    evaluateErrors('ARIMA(3,1,0)', actuals, arimaPreds, prevCloses),
    evaluateErrors('Gradient Boosted Trees', actuals, gbdtPreds, prevCloses),
  ].sort((a, b) => a.rmse - b.rmse);

  const winner = benchmarks[0];
  const residualSigma = Math.max(winner.residualStd, closes[n - 1] * 0.005);

  // Fit winning model on full historical series for forward multi-step horizon
  const workingCloses = [...closes];
  const fullArimaCoeffs = fitArimaP10(workingCloses, 3);
  const fullRsi = computeRSI(workingCloses, 14);
  const fullEma5 = computeEMA(workingCloses, 5);
  const fullEma15 = computeEMA(workingCloses, 15);
  const fullX: number[][] = [];
  const fullY: number[] = [];
  for (let k = 15; k < workingCloses.length - 1; k++) {
    fullX.push(buildFeatureVector(workingCloses, k, fullRsi, fullEma5, fullEma15));
    fullY.push(workingCloses[k] > 0 ? (workingCloses[k + 1] - workingCloses[k]) / workingCloses[k] : 0);
  }
  const fullGbdt = fitGbdtStumps(fullX, fullY, 18, 0.12);

  const lastDate = candles[n - 1].date;
  const futureDates = nextBusinessDays(lastDate, clampedHorizon);
  const forecast: ForecastPoint[] = [];

  for (let h = 1; h <= clampedHorizon; h++) {
    const prev = workingCloses[workingCloses.length - 1];
    let nextPred = prev;

    if (winner.model === 'ARIMA(3,1,0)') {
      nextPred = predictArimaNext(workingCloses, fullArimaCoeffs, 3);
    } else if (winner.model === 'Gradient Boosted Trees') {
      const r = computeRSI(workingCloses, 14);
      const e5 = computeEMA(workingCloses, 5);
      const e15 = computeEMA(workingCloses, 15);
      const feat = buildFeatureVector(workingCloses, workingCloses.length - 1, r, e5, e15);
      nextPred = Math.max(0.01, prev * (1 + predictGbdtReturn(fullGbdt, feat)));
    } else if (winner.model === 'Adaptive EMA') {
      const e10 = computeEMA(workingCloses, 10);
      const lastEma = e10[e10.length - 1] ?? prev;
      const prevEma = e10[e10.length - 2] ?? lastEma;
      nextPred = Math.max(0.01, prev + 0.3 * (lastEma - prevEma));
    }

    workingCloses.push(nextPred);
    const horizonSigma = residualSigma * Math.sqrt(h);
    forecast.push({
      step: h,
      date: futureDates[h - 1],
      predicted: round(nextPred, 2),
      lower90: round(Math.max(0.01, nextPred - 1.645 * horizonSigma), 2),
      upper90: round(nextPred + 1.645 * horizonSigma, 2),
      lower95: round(Math.max(0.01, nextPred - 1.96 * horizonSigma), 2),
      upper95: round(nextPred + 1.96 * horizonSigma, 2),
    });
  }

  return {
    symbol,
    name,
    engine: 'nodejs-walk-forward',
    validationMethod: 'expanding-window-walk-forward',
    trainingWindowMin: minTrain,
    validationSteps: validationIndices.length,
    horizonDays: clampedHorizon,
    selectedModel: winner.model,
    benchmarks,
    lastClose: round(closes[n - 1], 2),
    lastDate,
    forecast,
    disclaimer:
      'Statistical walk-forward benchmark for analytical research only. Past price trajectories and confidence intervals do not constitute investment advice.',
    generatedAt: new Date().toISOString(),
  };
}

export async function generateMarketForecast(params: {
  symbol: string;
  range?: '3mo' | '6mo' | '1y';
  horizonDays?: number;
}): Promise<ForecastResult> {
  recordUsageStat('forecastRequests');
  const range = params.range ?? '6mo';
  const horizonDays = Math.min(14, Math.max(3, Math.floor(params.horizonDays ?? 7)));
  const history = await getMarketHistory(params.symbol, range);

  // Optional isolated Python forecasting microservice bridge when configured in server env
  const pythonUrl = process.env.FORECAST_SERVICE_URL?.trim();
  if (isSafeHttpUrl(pythonUrl)) {
    try {
      const target = new URL('/forecast', pythonUrl);
      const res = await fetch(target.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: history.symbol,
          name: history.name,
          horizonDays,
          candles: history.candles,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const external = (await res.json()) as ForecastResult;
        if (Array.isArray(external.forecast) && Array.isArray(external.benchmarks)) {
          return { ...external, engine: 'python-microservice' };
        }
      }
    } catch {
      // Fall through cleanly to built-in walk-forward engine
    }
  }

  return runWalkForwardForecast(history.candles, history.symbol, history.name, horizonDays);
}
