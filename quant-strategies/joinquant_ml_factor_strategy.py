# -*- coding: utf-8 -*-
"""
聚宽策略：技术面 + 因子 + 机器学习 全市场量化策略
平台：JoinQuant 聚宽 (https://www.joinquant.com)
用法：复制全部内容 -> 聚宽"策略"编辑器 -> 设置回测区间 -> 运行回测

策略逻辑：
  1. 标的池：全 A 股，过滤 ST / 次新 / 停牌 / 涨跌停 / 低流动性
  2. 调仓：月度，每月首个交易日 9:30
  3. 特征分两层：
     - 技术面特征（送入 ML，point-in-time 可训练）：动量、反转、波动率、RSI、量比
     - 基本面因子（透明 z-score 加权）：PE、PB、ROE、换手率、市值、营收增速
  4. ML：RandomForest，每月用过去 250 日横截面数据训练，预测"未来5日收益进入前20%"概率
  5. 选股：0.6 * ML概率排名 + 0.4 * 因子排名，取前 30 只等权
  6. 风控：个股止损、单票仓位上限、买入时过滤涨跌停/停牌

注意：
  - 本策略为研究/回测用途，不构成投资建议，未对接实盘交易。
  - A 股散户程序化实盘需通过券商 QMT/PTrade 合规通道，本代码不含任何实盘下单对接。
  - 全市场 ML 训练在回测中较慢，可通过 g.universe_limit 调小股票池加速。
"""

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler


# ============================ 配置 ============================
class G:
    hold_num = 30            # 持仓数量
    weight_ml = 0.6          # ML 得分权重
    weight_factor = 0.4      # 因子得分权重
    train_days = 250         # ML 训练用历史交易日数
    label_horizon = 5        # 标签：未来 N 日收益
    label_top_quantile = 0.8 # 标签正样本：横截面收益前 20%
    universe_limit = 1500    # 股票池上限（按流动性排序后截断，0=不限），越小回测越快
    stop_loss = -0.08         # 个股止损线（-8%）
    max_position = 0.08       # 单票最大仓位


# ============================ 初始化 ============================
def initialize(context):
    set_benchmark('000300.XSHG')          # 基准：沪深300
    set_option('use_real_price', True)
    set_option('avoid_future_data', True) # 防未来函数
    # 滑点与交易成本
    set_slippage(FixedSlippage(0.002))
    set_order_cost(OrderCost(
        close_tax=0.001,
        open_commission=0.0003,
        close_commission=0.0003,
        min_commission=5
    ), type='stock')
    # 每月首个交易日调仓
    run_monthly(rebalance, monthday=1, time='9:30')
    log.info('策略初始化完成 | 持仓数=%d ML权重=%.2f 因子权重=%.2f 训练窗口=%d日'
             % (G.hold_num, G.weight_ml, G.weight_factor, G.train_days))


# ============================ 股票池 ============================
def get_universe(context):
    """全 A 股 -> 过滤 ST/次新/停牌/涨跌停/低流动性"""
    today = context.current_dt.date()
    df = get_all_securities(['stock'], date=today)
    # 过滤 ST/*ST（按 display_name）
    df = df[~df['display_name'].str.contains('ST', na=False)]
    # 过滤次新：上市超过 1 年
    df = df[(today - df['start_date']).dt.days > 365]
    stocks = list(df.index)
    # 过滤停牌、涨跌停
    current_data = get_current_data()
    stocks = [s for s in stocks
              if not current_data[s].paused
              and current_data[s].high_limit > current_data[s].low_limit]
    # 流动性过滤：按近 20 日均成交额取前 universe_limit 只
    if G.universe_limit and G.universe_limit > 0:
        amount = history(20, '1d', 'money', security_list=stocks)
        avg_amount = amount.mean().sort_values(ascending=False)
        stocks = list(avg_amount.head(G.universe_limit).index)
    return stocks


# ============================ 技术特征（向量计算）============================
def compute_technical_features(close, volume):
    """
    输入：close/volume 均为 DataFrame，index=日期，columns=股票
    返回：dict[特征名 -> DataFrame]，每个 DataFrame 同形状
    """
    rets = close.pct_change()
    feat = {}
    feat['mom_20'] = close.pct_change(20)                 # 20日动量
    feat['mom_60'] = close.pct_change(60)                 # 60日动量
    feat['rev_5']  = close.pct_change(5)                  # 5日反转
    feat['vol_20'] = rets.rolling(20).std()               # 20日波动率
    feat['vol_ratio'] = volume / volume.rolling(20).mean()  # 量比
    # RSI(14)
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.rolling(14).mean()
    avg_loss = loss.rolling(14).mean().replace(0, np.nan)
    rs = avg_gain / avg_loss
    feat['rsi_14'] = (100 - 100 / (1 + rs)).fillna(50)
    return feat


def stack_features(feat_dict, feature_names):
    """把多个 (日期 x 股票) DataFrame 拼成长表 (date, stock) x features"""
    series_list = [feat_dict[fn].stack().rename(fn) for fn in feature_names]
    X = pd.concat(series_list, axis=1)
    X.columns = feature_names
    return X


# ============================ ML 训练与预测 ============================
def train_predict_ml(close, volume, context):
    """
    用过去 train_days 日横截面训练 RandomForest，预测当日每只股票进入
    收益前 20% 的概率。返回 Series(index=股票, value=概率)。
    """
    feature_names = ['mom_20', 'mom_60', 'rev_5', 'vol_20', 'vol_ratio', 'rsi_14']
    feat = compute_technical_features(close, volume)

    # 标签：未来 label_horizon 日收益，横截面进入前 20% 记为 1
    fwd_ret = close.shift(-G.label_horizon) / close - 1
    label = (fwd_ret.rank(axis=1, pct=True) >= G.label_top_quantile).astype(int)

    X_all = stack_features(feat, feature_names)
    y_all = label.stack().rename('y')
    data = X_all.join(y_all, how='inner').dropna()

    # 仅用最近 train_days 个有标签的交易日
    valid_dates = sorted(data.index.get_level_values(0).unique())
    if len(valid_dates) < 60:
        log.warn('训练样本不足，ML 部分跳过')
        return None
    train_dates = valid_dates[-G.train_days:]
    data = data.loc[data.index.get_level_values(0).isin(train_dates)]

    X_train = data[feature_names].values
    y_train = data['y'].values.astype(int)

    # 标准化
    scaler = StandardScaler()
    X_train_s = scaler.fit_transform(X_train)

    model = RandomForestClassifier(
        n_estimators=80, max_depth=6, min_samples_leaf=30,
        n_jobs=-1, random_state=42, class_weight='balanced'
    )
    model.fit(X_train_s, y_train)

    # 取最后一日特征做预测
    last_date = close.index[-1]
    X_today = pd.DataFrame({fn: feat[fn].loc[last_date] for fn in feature_names})
    X_today = X_today.dropna()
    X_today_s = scaler.transform(X_today.values)
    proba = model.predict_proba(X_today_s)[:, 1]
    ml_score = pd.Series(proba, index=X_today.index, name='ml_prob')
    log.info('ML训练完成 样本数=%d 正样本率=%.3f 预测股票数=%d'
             % (len(X_train), y_train.mean(), len(ml_score)))
    return ml_score


# ============================ 基本面因子打分 ============================
def compute_factor_score(stocks, context):
    """基本面因子 z-score 加权打分，返回 Series(index=股票)"""
    q = query(
        valuation.code,
        valuation.pe_ratio,
        valuation.pb_ratio,
        valuation.market_cap,
        valuation.turnover_ratio,
        indicator.roe,
        indicator.inc_revenue_year_on_year,
    ).filter(valuation.code.in_(stocks))
    df = get_fundamentals(q, date=context.current_dt.date())
    if df is None or len(df) == 0:
        return None
    df = df.set_index('code')

    # 因子方向：PE/PB/市值 越小越好 -> 取负；ROE/营收增速/换手 越大越好
    factors = pd.DataFrame(index=df.index)
    factors['ep']   = 1 / df['pe_ratio'].replace(0, np.nan)      # 盈利收益率
    factors['bp']   = 1 / df['pb_ratio'].replace(0, np.nan)       # 账面收益率
    factors['size'] = -df['market_cap']                           # 小市值
    factors['roe']  = df['roe']
    factors['rev_grow'] = df['inc_revenue_year_on_year']
    factors['turnover'] = df['turnover_ratio']

    # 横截面 z-score，截尾去极值
    z = factors.apply(lambda s: (s - s.mean()) / s.std())
    z = z.clip(-3, 3)
    # 等权汇总
    score = z.mean(axis=1).rename('factor_score')
    return score


# ============================ 组合选股 ============================
def select_stocks(ml_score, factor_score, context):
    """ML 概率排名 + 因子排名 加权 -> 取前 hold_num 只"""
    # 排名归一到 [0,1]，越大越好
    ml_rank = ml_score.rank(pct=True) if ml_score is not None else None
    fac_rank = factor_score.rank(pct=True) if factor_score is not None else None

    # 两者都缺失则无法选股
    if ml_rank is None and fac_rank is None:
        return []

    if ml_rank is not None and fac_rank is not None:
        # 对齐
        common = ml_rank.index.intersection(fac_rank.index)
        ml_rank, fac_rank = ml_rank.loc[common], fac_rank.loc[common]
        combined = (G.weight_ml * ml_rank + G.weight_factor * fac_rank)
    elif ml_rank is not None:
        combined = ml_rank
    else:
        combined = fac_rank

    combined = combined.dropna()
    return list(combined.nlargest(G.hold_num).index)


# ============================ 交易执行 ============================
def rebalance(context):
    stocks = get_universe(context)
    if not stocks:
        log.warn('股票池为空，跳过调仓')
        return

    # 取历史价量
    count = G.train_days + 70   # 多取一些保证滚动指标有足够数据
    close = history(count, '1d', 'close', security_list=stocks)
    volume = history(count, '1d', 'volume', security_list=stocks)

    ml_score = train_predict_ml(close, volume, context)
    factor_score = compute_factor_score(stocks, context)
    target_stocks = select_stocks(ml_score, factor_score, context)

    if not target_stocks:
        log.warn('未选出标的，跳过调仓')
        return

    # 止损：持仓中亏损超过 stop_loss 的先清仓
    positions = context.portfolio.positions
    current_data = get_current_data()
    for code in list(positions.keys()):
        pos = positions[code]
        if pos.price == 0:
            continue
        pnl_ratio = (pos.price - pos.avg_cost) / pos.avg_cost
        if pnl_ratio <= G.stop_loss:
            order_target_value(code, 0)
            log.info('止损清仓 %s 亏损=%.2f%%' % (code, pnl_ratio * 100))

    # 目标仓位等权，单票上限 max_position
    weight = min(1.0 / G.hold_num, G.max_position)
    target_value = {}
    for code in target_stocks:
        # 买入时过滤涨跌停/停牌
        cd = current_data[code]
        if cd.paused or cd.high_limit <= cd.low_limit:
            continue
        target_value[code] = context.portfolio.total_value * weight

    # 调仓：先卖后买
    for code in list(positions.keys()):
        if code not in target_value:
            order_target_value(code, 0)
    for code, value in target_value.items():
        order_target_value(code, value)

    log.info('调仓完成 持仓数=%d 目标权重=%.2f%%' % (len(target_value), weight * 100))


# ============================ 风险后处理 ============================
def after_code_changed(context):
    """聚宽回测结束/暂停时调用"""
    pass
