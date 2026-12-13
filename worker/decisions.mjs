// Auditable conditions on the last two completed observations, not orders.
export function evaluateConditions(market,analysis){
  const asOf=analysis?.asOf??market?.asOf??null;
  const scope=(market?.via==='snapshot'?'备用快照，仅回看截至该日的条件。':'基于已结束的交易日，不是实时交易建议。')
    +(market?.priceKind==='单位净值'?' 场外基金申赎按适用开放日净值，不保证界面价格。':'');
  const ret={asOf,scope,buy:{state:'无法判断',detail:'需要及时、连续且可比的历史样本。'},sell:{state:'无法判断',detail:'需要及时、连续且可比的历史样本。'}};
  if(analysis?.status!=='ok'||!analysis.levels)return ret;
  const {buy,exit}=analysis.levels;
  const [prev,last]=(market.points??[]).filter(p=>p.date<=asOf&&Number.isFinite(p.close)).slice(-2);
  if(!last||!prev||last.date!==asOf)return ret;
  const x=last.close,y=prev.close;
  if(x<buy.low)ret.buy={state:'下沿失守',detail:'最新观测低于此前下沿，企稳条件未满足。'};
  else if(y>=buy.low&&y<=buy.high&&x>buy.high&&x<=exit.low)
    ret.buy={state:'初步企稳条件满足',detail:'上一期位于下沿区，最新一期回到中段；继续核对下一期。'};
  else if(x<=buy.high)ret.buy={state:'临近下沿，尚未企稳',detail:'在下沿区，等待回到中段后再评估。'};
  else ret.buy={state:'观察条件未触发',detail:'没有从下沿回到中段的组合。'};
  if(x>exit.high)ret.sell={state:'突破上沿',detail:'上沿回落条件不适用。'};
  else if(y>=exit.low&&y<=exit.high&&x<exit.low)
    ret.sell={state:'转弱观察条件满足',detail:'上一期位于上沿区，最新一期回落；仍需结合目标和费用。'};
  else if(x<buy.low||(analysis.metrics?.ma20!=null&&x<analysis.metrics.ma20&&y>x))
    ret.sell={state:'留意下行风险',detail:'失守下沿，或低于 20 期均线并继续回落；不代表必须卖出。'};
  else ret.sell={state:'观察条件未触发',detail:'没有出现上沿向下回落的组合。'};
  return ret;
}
