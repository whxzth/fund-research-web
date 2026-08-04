import React, { useMemo, useState } from 'react';
import { BellRing, CalendarClock, Check, Download, Save, ShieldAlert } from 'lucide-react';
import { formatCurrency, formatNumber, formatPercent, ToneBadge } from './Common.jsx';
import { fetchPortfolioState, savePortfolioState } from '../lib/apiClient.js';
import { finiteNumber } from '../lib/numeric.js';

function finite(value, fallback = null) {
  return finiteNumber(value) ?? fallback;
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function PlanPanel({ plan, fund, onApply }) {
  const [saved, setSaved] = useState(false);
  const [reminded, setReminded] = useState(false);
  const status = plan?.status === 'ready' ? 'positive' : 'warning';
  const targetWeight = finite(plan?.targetWeight, 0) * 100;
  const maxWeight = finite(plan?.maxWeight, 0) * 100;
  const confidence = finite(plan?.confidence);
  const batches = useMemo(() => [
    ['首批', plan?.entry?.firstBatchWeight],
    ['第二批', plan?.entry?.secondBatchWeight],
    ['确认批', plan?.entry?.finalBatchWeight],
  ].filter((item) => finite(item[1], 0) > 0), [plan]);

  if (!plan) return null;

  async function savePlan() {
    const key = 'nav-research-plans-v1';
    const previous = JSON.parse(window.localStorage.getItem(key) || '[]');
    const record = { ...plan, code: fund?.code, name: fund?.name, savedAt: new Date().toISOString() };
    const next = [record, ...previous.filter((item) => item.code !== record.code)].slice(0, 30);
    try {
      const remote = await fetchPortfolioState();
      const remotePlans = Array.isArray(remote?.plans) && remote.plans.length ? remote.plans : previous;
      await savePortfolioState({ plans: [record, ...remotePlans.filter((item) => item.code !== record.code)].slice(0, 30) }, { revision: remote?.revision });
    } catch {
      // Local storage remains the offline fallback.
    }
    window.localStorage.setItem(key, JSON.stringify(next));
    setSaved(true);
  }

  async function addReminder() {
    const notificationPermission = 'Notification' in window && Notification.permission === 'default'
      ? Notification.requestPermission().catch(() => 'denied')
      : Promise.resolve('Notification' in window ? Notification.permission : 'unsupported');
    const key = 'nav-research-reminders-v1';
    const previous = JSON.parse(window.localStorage.getItem(key) || '[]');
    const record = { code: fund?.code, name: fund?.name, date: plan.reviewDate, type: 'plan-review', delivery: 'in-app-when-open', createdAt: new Date().toISOString() };
    const next = [record, ...previous.filter((item) => !(item.code === record.code && item.date === record.date))].slice(0, 50);
    try {
      const remote = await fetchPortfolioState();
      const remoteReminders = Array.isArray(remote?.reminders) && remote.reminders.length ? remote.reminders : previous;
      await savePortfolioState({ reminders: [record, ...remoteReminders.filter((item) => !(item.code === record.code && item.date === record.date))].slice(0, 50) }, { revision: remote?.revision });
    } catch {
      // Local storage remains the offline fallback.
    }
    window.localStorage.setItem(key, JSON.stringify(next));
    await notificationPermission;
    setReminded(true);
  }

  function exportPlan() {
    const rows = [
      ['基金代码', fund?.code], ['基金名称', fund?.name], ['计划状态', plan.status], ['动作', plan.actionLabel],
      ['目标仓位', `${targetWeight.toFixed(1)}%`], ['仓位上限', `${maxWeight.toFixed(1)}%`], ['复核日期', plan.reviewDate],
      ['参考净值', plan.entry?.referencePrice], ['入场区间下限', plan.entry?.rangeLow], ['入场区间上限', plan.entry?.rangeHigh],
      ['止损线', plan.exits?.stopLoss], ['止盈线', plan.exits?.takeProfit],
      ...plan.scenarios.map((scenario) => [`情景:${scenario.label}`, `${scenario.action}；触发：${scenario.trigger}`]),
    ];
    download(`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\n')}`, `${fund?.code || 'fund'}-investment-plan.csv`, 'text/csv;charset=utf-8');
  }

  return (
    <section className="data-panel plan-panel" aria-label="投资计划">
      <div className="panel-heading">
        <div>
          <h2>可执行投资计划</h2>
          <p>计划版本 {plan.planVersion} · 数据截至 {plan.model?.dataAsOf || '--'}</p>
        </div>
        <div className="plan-actions">
          <ToneBadge label={plan.actionLabel} tone={status} />
          <button className="icon-button" type="button" onClick={savePlan} title="保存计划" aria-label="保存计划"><Save size={16} /></button>
          <button className="icon-button" type="button" onClick={exportPlan} title="导出计划" aria-label="导出计划"><Download size={16} /></button>
        </div>
      </div>
      <div className="plan-summary-grid">
        <div><small>目标仓位</small><strong className="numeric">{targetWeight.toFixed(1)}%</strong><span>上限 {maxWeight.toFixed(1)}%</span></div>
        <div><small>置信度</small><strong className="numeric">{confidence === null ? '--' : formatPercent(confidence * 100, 1)}</strong><span>{plan.status === 'wait' ? '已降级为等待' : '可按条件执行'}</span></div>
        <div><small>参考净值</small><strong className="numeric">{formatNumber(plan.entry?.referencePrice, 4)}</strong><span>入场区间 {formatNumber(plan.entry?.rangeLow, 4)} - {formatNumber(plan.entry?.rangeHigh, 4)}</span></div>
        <div><small>下次复核</small><strong className="numeric">{plan.reviewDate || '--'}</strong><span>{plan.reviewHorizonDays || '--'} 个交易日窗口</span></div>
      </div>
      {plan.warnings?.length ? <div className="plan-warning-list"><ShieldAlert size={16} /><div>{plan.warnings.map((warning) => <span key={warning}>{warning}</span>)}</div></div> : null}
      <div className="plan-grid">
        <div className="plan-block">
          <h3>执行步骤</h3>
          {batches.length ? batches.map(([label, weight]) => <div className="plan-step" key={label}><span>{label}</span><b className="numeric">{(weight * 100).toFixed(1)}%</b><small>达到入场条件后执行</small></div>) : <div className="plan-step plan-step-muted"><span>暂不新增</span><small>等待数据或趋势确认</small></div>}
          <p className="plan-note">{plan.execution?.instrumentType === 'etf' ? plan.execution.etfRule : plan.execution?.fundRule}</p>
        </div>
        <div className="plan-block">
          <h3>风险边界</h3>
          <div className="plan-levels"><span><small>止损参考</small><b className="numeric">{formatNumber(plan.exits?.stopLoss, 4)}</b></span><span><small>止盈参考</small><b className="numeric">{formatNumber(plan.exits?.takeProfit, 4)}</b></span></div>
          <ul className="plan-list">{(plan.exits?.invalidation || []).map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      </div>
      <div className="plan-scenarios">
        <h3>情景决策</h3>
        <div className="scenario-grid">{(plan.scenarios || []).map((scenario) => <article className={`scenario-card scenario-${scenario.tone}`} key={scenario.label}><div><strong>{scenario.label}</strong><span className="numeric">{scenario.probability === null ? '--' : formatPercent(scenario.probability * 100, 1)}</span></div><p>{scenario.action}</p><small>触发：{scenario.trigger}</small><em>失效：{scenario.invalidation}</em></article>)}</div>
      </div>
      <div className="plan-footer-actions">
        <button className="button button-secondary" type="button" onClick={addReminder} title="网站打开时检查到期计划"><BellRing size={15} />{reminded ? '已加入站内复核提醒' : '加入站内复核提醒'}</button>
        {onApply ? <button className="button button-primary" type="button" onClick={() => onApply(plan)}><Check size={15} />应用到模拟组合</button> : null}
        {saved ? <span className="plan-saved"><CalendarClock size={14} />已保存当前版本</span> : null}
      </div>
    </section>
  );
}
