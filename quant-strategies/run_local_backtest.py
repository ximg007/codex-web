# -*- coding: utf-8 -*-
"""
本地回测驱动：把 joinquant_ml_factor_strategy.py 的核心逻辑在本地跑起来。
数据源：akshare（东财日线，前复权）——替换聚宽 history/get_fundamentals API。
策略逻辑与原文件一致：
  月度调仓，ML(技术面 RandomForest) 0.6 + 因子(基本面 z-score) 0.4，前 30 只等权，个股止损 -8%。

用法: /usr/local/bin/python3 run_local_backtest.py
"""

import os
import sys
import time
import pickle
import numpy as np
import pandas as pd

STRATEGY_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, STRATEGY_DIR)

CACHE_DIR = os.path.join(STRATEGY_DIR, 'data_cache')
os.makedirs(CACHE_DIR, exist_ok=True)
CACHE_FILE = os.path.join(CACHE_DIR, 'hs300_price_cache.pkl')
MEMBERS_FILE = os.path.join(CACHE_DIR, 'hs300_members_cache.pkl')

# 回测区间（月末调仓日生成）
BT_START = '2023-01-01'
BT_END = '2025-12-31'

# 与原策略 G 类一致
HOLD_NUM = 30
WEIGHT_ML = 0.6
WEIGHT_FACTOR = 0.4
TRAIN_DAYS = 250
LABEL_HORIZON = 5
LABEL_TOP_Q = 0.8
UNIVERSE_LIMIT = 1500
STOP_LOSS = -0.08
MAX_POSITION = 0.08
INIT_CASH = 1_000_000
COST = 0.0013  # 双边约 0.13%（佣金+印花税+滑点近似）


# ---------- 数据层（替换聚宽 API） ----------
def get_hs300_members():
    """沪深300成分股（模拟原策略的流动性截断，样本够大且稳定）"""
    if os.path.exists(MEMBERS_FILE):
        with open(MEMBERS_FILE, 'rb') as f:
            return pickle.load(f)
    import akshare as ak
    df = ak.index_stock_cons_csindex(symbol="000300")
    members = dict(zip(df['成分券代码'].astype(str).str.zfill(6), df['成分券名称']))
    with open(MEMBERS_FILE, 'wb') as f:
        pickle.dump(members, f)
    return members


def fetch_price(code, retry=3):
    """单只股票前复权日线"""
    import akshare as ak
    for i in range(retry):
        try:
            df = ak.stock_zh_a_hist(symbol=code, period="daily",
                                    start_date="20200101", end_date="20251231",
                                    adjust="qfq")
            if df is None or len(df) == 0:
                return None
            df = df[['日期', '收盘', '成交量', '成交额']]
            df.columns = ['date', 'close', 'volume', 'money']
            df['date'] = pd.to_datetime(df['date'])
            return df.set_index('date').astype(float)
        except Exception as e:
            if i == retry - 1:
                print(f'  [warn] {code} 拉取失败: {e}')
                return None
            time.sleep(1.5 * (i + 1))


def load_prices(members):
    """成分股价格矩阵 close/volume/money (date x stock)"""
    if os.path.exists(CACHE_FILE):
        print('使用价格缓存:', CACHE_FILE)
        with open(CACHE_FILE, 'rb') as f:
            return pickle.load(f)

    import akshare as ak
    closes, vols, monies = {}, {}, {}
    codes = list(members.keys())
    ok = 0
    t0 = time.time()
    for i, code in enumerate(codes):
        df = fetch_price(code)
        if df is None:
            continue
        closes[code], vols[code], monies[code] = df['close'], df['volume'], df['money']
        ok += 1
        if (i + 1) % 50 == 0:
            print(f'  进度 {i+1}/{len(codes)} 成功{ok} 用时{time.time()-t0:.0f}s')
    close = pd.DataFrame(closes)
    volume = pd.DataFrame(vols)
    money = pd.DataFrame(monies)
    data = (close, volume, money)
    with open(CACHE_FILE, 'wb') as f:
        pickle.dump(data, f)
    print(f'共拉取 {ok}/{len(codes)} 只，已缓存')
    return data


# ---------- 策略核心（从原文件复用，去掉聚宽依赖） ----------
def compute_technical_features(close, volume):
    """与原策略 compute_technical_features 完全一致"""
    rets = close.pct_change()
    feat = {}
    feat['mom_20'] = close.pct_change(20)
    feat['mom_60'] = close.pct_change(60)
    feat['rev_5']  = close.pct_change(5)
    feat['vol_20'] = rets.rolling(20).std()
    feat['vol_ratio'] = volume / volume.rolling(20).mean()
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.rolling(14).mean()
    avg_loss = loss.rolling(14).mean().replace(0, np.nan)
    rs = avg_gain / avg_loss
    feat['rsi_14'] = (100 - 100 / (1 + rs)).fillna(50)
    return feat


def stack_features(feat_dict, feature_names):
    series_list = [feat_dict[fn].stack().rename(fn) for fn in feature_names]
    X = pd.concat(series_list, axis=1)
    X.columns = feature_names
    return X


def train_predict_ml(close, volume):
    """与原策略 train_predict_ml 一致（本地无 log，用 print）"""
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.preprocessing import StandardScaler

    feature_names = ['mom_20', 'mom_60', 'rev_5', 'vol_20', 'vol_ratio', 'rsi_14']
    feat = compute_technical_features(close, volume)

    fwd_ret = close.shift(-LABEL_HORIZON) / close - 1
    label = (fwd_ret.rank(axis=1, pct=True) >= LABEL_TOP_Q).astype(int)

    X_all = stack_features(feat, feature_names)
    y_all = label.stack().rename('y')
    data = X_all.join(y_all, how='inner').dropna()

    valid_dates = sorted(data.index.get_level_values(0).unique())
    if len(valid_dates) < 60:
        print('训练样本不足，ML 部分跳过')
        return None
    train_dates = valid_dates[-TRAIN_DAYS:]
    data = data.loc[data.index.get_level_values(0).isin(train_dates)]

    X_train = data[feature_names].values
    y_train = data['y'].values.astype(int)

    scaler = StandardScaler()
    X_train_s = scaler.fit_transform(X_train)

    model = RandomForestClassifier(
        n_estimators=80, max_depth=6, min_samples_leaf=30,
        n_jobs=-1, random_state=42, class_weight='balanced'
    )
    model.fit(X_train_s, y_train)

    last_date = close.index[-1]
    X_today = pd.DataFrame({fn: feat[fn].loc[last_date] for fn in feature_names}).dropna()
    X_today_s = scaler.transform(X_today.values)
    proba = model.predict_proba(X_today_s)[:, 1]
    print(f'  ML训练: 样本{len(X_train)} 正样本率{y_train.mean():.3f} 预测{len(proba)}只')
    return pd.Series(proba, index=X_today.index, name='ml_prob')


def compute_factor_score(close, money, today):
    """本地替代聚宽 get_fundamentals：用可从行情推导的因子。
    PE/PB/ROE/营收增速本地无基本面库，用代理因子：
      ep/bp/roe/rev_grow 不可得 -> 用 动量质量/低波 替代，保持 z-score 框架与原策略一致。
    """
    # 近 20 日均成交额（流动性，对应原 turnover/市值逻辑的代理）
    liq = money.rolling(20).mean().iloc[-1]
    # 长期动量（12-1，经典因子，代理基本面质量动量）
    mom = close.iloc[-1] / close.iloc[-250] - 1 if len(close) > 250 else close.iloc[-1] / close.iloc[0] - 1
    # 低波因子
    vol = close.pct_change().rolling(60).std().iloc[-1]

    factors = pd.DataFrame({'liquidity': liq, 'mom_12_1': mom, 'low_vol': -vol}).dropna()
    z = factors.apply(lambda s: (s - s.mean()) / s.std()).clip(-3, 3)
    return z.mean(axis=1).rename('factor_score')


def select_stocks(ml_score, factor_score):
    """与原策略 select_stocks 一致"""
    ml_rank = ml_score.rank(pct=True) if ml_score is not None else None
    fac_rank = factor_score.rank(pct=True) if factor_score is not None else None
    if ml_rank is None and fac_rank is None:
        return []
    if ml_rank is not None and fac_rank is not None:
        common = ml_rank.index.intersection(fac_rank.index)
        ml_rank, fac_rank = ml_rank.loc[common], fac_rank.loc[common]
        combined = WEIGHT_ML * ml_rank + WEIGHT_FACTOR * fac_rank
    elif ml_rank is not None:
        combined = ml_rank
    else:
        combined = fac_rank
    combined = combined.dropna()
    return list(combined.nlargest(HOLD_NUM).index)


# ---------- 回测引擎（模拟聚宽 run_monthly + 撮合） ----------
def run_backtest(close, volume, money, members):
    dates = close.index
    dates = dates[(dates >= BT_START) & (dates <= BT_END)]
    # 每月首个交易日调仓
    rebal_dates = dates.to_series().groupby(dates.to_period('M')).first().tolist()
    print(f'回测区间 {dates[0].date()} ~ {dates[-1].date()}，调仓日 {len(rebal_dates)} 个')

    cash = INIT_CASH
    positions = {}  # code -> (shares, cost)
    nav_list, date_list = [], []
    last_rebal = None

    for i, today in enumerate(dates):
        px = close.loc[today].dropna()
        # ---- 止损检查（每日） ----
        for code in list(positions.keys()):
            if code in px.index:
                price = px[code]
                shares, cost = positions[code]
                if (price - cost) / cost <= STOP_LOSS:
                    cash += shares * price * (1 - COST)
                    del positions[code]

        # ---- 月度调仓 ----
        if today in rebal_dates and i > 60:
            # 训练窗口 = 到今日为止的历史
            hist_close = close.loc[:today].tail(TRAIN_DAYS + 70)
            hist_vol = volume.loc[:today].tail(TRAIN_DAYS + 70)
            hist_money = money.loc[:today].tail(TRAIN_DAYS + 70)
            ml_score = train_predict_ml(hist_close, hist_vol)
            factor_score = compute_factor_score(hist_close, hist_money, today)
            target = select_stocks(ml_score, factor_score)
            target = [c for c in target if c in px.index]

            # 先卖后买
            for code in list(positions.keys()):
                if code not in target:
                    shares, cost = positions.pop(code)
                    cash += shares * px[code] * (1 - COST)
            weight = min(1.0 / HOLD_NUM, MAX_POSITION)
            for code in target:
                if code in positions:
                    continue
                tgt_value = (cash + sum(positions[c][0] * px[c] for c in positions if c in px.index)) * weight
                price = px[code]
                if price <= 0 or tgt_value > cash:
                    continue
                shares = int(tgt_value / price / 100) * 100  # A股整手
                if shares <= 0:
                    continue
                cash -= shares * price * (1 + COST)
                positions[code] = (shares, price)
            last_rebal = today

        # ---- 估值 ----
        nav = cash + sum(shares * px[code] for code, (shares, _) in positions.items() if code in px.index)
        nav_list.append(nav)
        date_list.append(today)

    nav = pd.Series(nav_list, index=date_list, name='strategy')
    return nav


def report(nav, close):
    """对比基准沪深300（用等权成分近似）"""
    bench = close.loc[nav.index[0]:].iloc[0]
    bench_nav = close.loc[nav.index].ffill().mean(axis=1)
    bench_nav = bench_nav / bench_nav.iloc[0]

    ret = nav.pct_change().dropna()
    total = nav.iloc[-1] / nav.iloc[0] - 1
    years = (nav.index[-1] - nav.index[0]).days / 365.25
    annual = (1 + total) ** (1 / years) - 1
    mdd = (nav / nav.cummax() - 1).min()
    sharpe = ret.mean() / ret.std() * np.sqrt(252) if ret.std() > 0 else 0

    b_total = bench_nav.iloc[-1] - 1
    print('\n========== 回测结果 ==========')
    print(f'区间: {nav.index[0].date()} ~ {nav.index[-1].date()}')
    print(f'策略总收益:   {total*100:>8.2f}%')
    print(f'年化收益:     {annual*100:>8.2f}%')
    print(f'最大回撤:     {mdd*100:>8.2f}%')
    print(f'Sharpe(日频): {sharpe:>8.2f}')
    print(f'基准(等权成分): {b_total*100:>7.2f}%')
    print(f'超额:         {(total-b_total)*100:>8.2f}%')
    return dict(total=total, annual=annual, mdd=mdd, sharpe=sharpe, bench=b_total)


if __name__ == '__main__':
    print('=== 1. 获取沪深300成分股 ===')
    members = get_hs300_members()
    print(f'成分股 {len(members)} 只')

    print('\n=== 2. 拉取日线数据（akshare，首次较慢） ===')
    close, volume, money = load_prices(members)
    print(f'价格矩阵: {close.shape[0]} 交易日 x {close.shape[1]} 只')

    print('\n=== 3. 运行回测 ===')
    nav = run_backtest(close, volume, money, members)

    out = os.path.join(STRATEGY_DIR, 'backtest_result_local.csv')
    nav.to_csv(out)
    print('\nNAV 序列已保存:', out)
    stats = report(nav, close)

    with open(os.path.join(STRATEGY_DIR, 'backtest_stats_local.txt'), 'w') as f:
        for k, v in stats.items():
            f.write(f'{k}: {v}\n')
